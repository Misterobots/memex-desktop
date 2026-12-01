"""PalaceService end to end on a real (temporary) upstream palace with a fake embedder: many threads can
write and search at once without the deadlock that calling upstream directly produces."""
import os
import sys
import threading

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))


def _import_cleanly(*modules):
    saved_path = list(sys.path)
    saved = {k: v for k, v in sys.modules.items() if k == "grpc" or k.startswith("grpc.")}
    sys.path[:] = [p for p in sys.path if os.path.abspath(p) != _AGENTS]
    for k in saved:
        sys.modules.pop(k, None)
    try:
        for m in modules:
            __import__(m)
        return True
    except ImportError:
        return False
    finally:
        sys.path[:] = saved_path
        for k in [k for k in sys.modules if k == "grpc" or k.startswith("grpc.")]:
            sys.modules.pop(k, None)
        sys.modules.update(saved)


if not _import_cleanly("chromadb", "mempalace.embedding", "mempalace.config"):
    pytest.skip("needs chromadb and mempalace >= 3.10; run with the pinned version", allow_module_level=True)
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

import numpy as np  # noqa: E402
from memex_memory import palace  # noqa: E402
from memex_memory.embedder import GemmaEmbedder  # noqa: E402
from memex_memory.lane import LaneFull  # noqa: E402
from memex_memory.service import PalaceService  # noqa: E402


def bag(texts, is_query):
    out = []
    for t in texts:
        v = np.zeros(768, dtype=np.float32)
        for w in t.lower().replace("?", "").replace(":", " ").split():
            v[hash(w) % 768] += 1.0
        out.append(v / max(1e-9, float(np.linalg.norm(v))))
    return out


@pytest.fixture
def svc(tmp_path, monkeypatch):
    from mempalace import embedding as up
    before, env = dict(up._EF_CACHE), os.environ.get("MEMPALACE_EMBEDDING_MODEL")
    monkeypatch.setenv("MEMPALACE_PALACE_PATH", str(tmp_path / "palace"))
    monkeypatch.setenv("MEMPALACE_CONFIG_DIR", str(tmp_path / "config"))
    s = PalaceService(GemmaEmbedder(embed_fn=bag))
    yield s
    s.close()
    up._EF_CACHE.clear(); up._EF_CACHE.update(before)
    if env is None:
        os.environ.pop("MEMPALACE_EMBEDDING_MODEL", None)
    else:
        os.environ["MEMPALACE_EMBEDDING_MODEL"] = env


def test_add_then_search_finds_the_memory(svc):
    assert svc.add("w", "r", "the harness stores sessions in sqlite", added_by="test")["success"]
    assert svc.add("w", "r", "cats sleep on warm laptops", added_by="test")["success"]
    hits = svc.search("where are sessions stored in sqlite", 1)["results"]
    assert "sqlite" in hits[0]["text"]
    assert palace.query_lane_in_use(svc._embedder, 0)


def test_many_threads_writing_and_searching_at_once_do_not_deadlock(svc):
    """The scenario that hung for 43 minutes when threads called upstream directly."""
    svc.add("w", "warm", "warm-up entry")
    errors, stop = [], threading.Event()

    def writer(k):
        for i in range(10):
            try:
                r = svc.add("w", f"room{k}", f"note {k}-{i} about queues and locks", added_by=f"agent{k}", timeout=60)
                if not r.get("success"):
                    errors.append(r)
            except Exception as e:      # noqa: BLE001
                errors.append(repr(e))

    def reader():
        while not stop.is_set():
            try:
                svc.search("queues locks", 3, timeout=60)
            except Exception as e:      # noqa: BLE001
                errors.append(repr(e))

    writers = [threading.Thread(target=writer, args=(k,)) for k in range(8)]
    readers = [threading.Thread(target=reader, daemon=True) for _ in range(2)]
    [t.start() for t in readers + writers]
    for t in writers:
        t.join(120)
    stop.set()
    assert not any(t.is_alive() for t in writers), "writers hung: upstream was probably called from two threads"
    assert errors == []
    assert svc.status()["total_drawers"] == 81
    assert svc.stats()["lane"]["errors"] == 0


def test_a_writer_that_cannot_get_in_gets_a_clear_error(tmp_path, monkeypatch):
    from mempalace import embedding as up
    before = dict(up._EF_CACHE)
    monkeypatch.setenv("MEMPALACE_PALACE_PATH", str(tmp_path / "palace"))
    monkeypatch.setenv("MEMPALACE_CONFIG_DIR", str(tmp_path / "config"))
    gate = threading.Event()
    s = PalaceService(GemmaEmbedder(embed_fn=lambda t, q: (gate.wait(5), bag(t, q))[1]), max_pending_writes=1)
    try:
        first = threading.Thread(target=lambda: s.add("w", "r", "first, held in the embedder"))
        first.start()
        import time; time.sleep(0.3)
        with pytest.raises(LaneFull):
            s.add("w", "r", "second", timeout=0.2)
        gate.set()
        first.join(10)
    finally:
        gate.set()
        s.close()
        up._EF_CACHE.clear(); up._EF_CACHE.update(before)


def test_a_second_palace_in_the_same_process_gets_its_own_first_write(tmp_path, monkeypatch):
    """Upstream's cached connection used to send the first write to the previous palace."""
    from mempalace import embedding as up
    before = dict(up._EF_CACHE)
    counts = []
    try:
        for name in ("one", "two"):
            monkeypatch.setenv("MEMPALACE_PALACE_PATH", str(tmp_path / name / "palace"))
            monkeypatch.setenv("MEMPALACE_CONFIG_DIR", str(tmp_path / name / "config"))
            s = PalaceService(GemmaEmbedder(embed_fn=bag))
            for i in range(3):
                assert s.add("w", "r", f"entry {i} in {name}")["success"]
            counts.append(s.status()["total_drawers"])
            s.close()
    finally:
        up._EF_CACHE.clear(); up._EF_CACHE.update(before)
    assert counts == [3, 3]
