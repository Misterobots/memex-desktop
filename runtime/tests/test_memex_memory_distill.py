"""Distillation: parsing messy model output (runs everywhere) and the queue + store flow (needs upstream)."""
import json
import os
import sys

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


HAVE_UPSTREAM = _import_cleanly("chromadb", "mempalace.embedding", "mempalace.config")
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

import numpy as np  # noqa: E402
from memex_memory import distill  # noqa: E402

ITEM = {"content": "Use area and domain only for HassTurnOff", "type": "procedural", "domain": "devops"}


# ── parsing: no upstream needed ───────────────────────────────────────────────
def test_parses_a_clean_array_a_fenced_block_and_prose_around_it():
    arr = json.dumps([ITEM])
    assert distill.parse_llm_json(arr)[0]["content"].startswith("Use area")
    assert distill.parse_llm_json(f"```json\n{arr}\n```")[0]["type"] == "procedural"
    assert distill.parse_llm_json(f"Sure! Here you go:\n{arr}\nHope that helps.")[0]["domain"] == "devops"


def test_repairs_trailing_commas_missing_commas_and_a_cut_off_tail():
    assert len(distill.parse_llm_json('[{"content": "a", "type": "semantic"},]')) == 1
    assert len(distill.parse_llm_json('[{"content": "a", "type": "semantic"} {"content": "b", "type": "semantic"}]')) == 2
    cut = '[{"content": "a", "type": "semantic"}, {"content": "b", "type": "sem'
    assert [m["content"] for m in distill.parse_llm_json(cut)] == ["a"]


def test_garbage_gives_none_and_validation_normalises_items():
    assert distill.parse_llm_json("I could not find anything.") is None
    items = distill.validate([{"content": " fact ", "type": "WEIRD", "domain": ""}, {"content": "", "type": "semantic"}, {"type": "semantic"}, "x"])
    assert items == [{"content": "fact", "type": "semantic", "domain": "general"}]
    assert len(distill.validate([{"content": "x" * 900, "type": "semantic"}])[0]["content"]) == 500


def test_keywords_drop_short_and_filler_words():
    assert distill.keywords("What was the printer firmware version again?") == ["printer", "firmware", "version"]


# ── the flow: needs upstream ──────────────────────────────────────────────────
pytestmark_flow = pytest.mark.skipif(not HAVE_UPSTREAM, reason="needs chromadb and mempalace >= 3.10")


def bag(texts, is_query):
    out = []
    for t in texts:
        v = np.zeros(768, dtype=np.float32)
        for w in t.lower().replace("?", "").replace(".", " ").split():
            v[hash(w) % 768] += 1.0
        out.append(v / max(1e-9, float(np.linalg.norm(v))))
    return out


@pytest.fixture
def parts(tmp_path, monkeypatch):
    from memex_memory.embedder import GemmaEmbedder
    from memex_memory.memories import MemoryService
    from memex_memory.service import PalaceService
    from memex_memory.store import Store
    from mempalace import embedding as up
    before, env = dict(up._EF_CACHE), os.environ.get("MEMPALACE_EMBEDDING_MODEL")
    monkeypatch.setenv("MEMPALACE_PALACE_PATH", str(tmp_path / "palace"))
    monkeypatch.setenv("MEMPALACE_CONFIG_DIR", str(tmp_path / "config"))
    palace, store = PalaceService(GemmaEmbedder(embed_fn=bag)), Store(tmp_path / "s.sqlite")
    yield MemoryService(palace, store)
    palace.close(); store.close()
    up._EF_CACHE.clear(); up._EF_CACHE.update(before)
    if env is None:
        os.environ.pop("MEMPALACE_EMBEDDING_MODEL", None)
    else:
        os.environ["MEMPALACE_EMBEDDING_MODEL"] = env


@pytestmark_flow
def test_distill_stores_what_the_model_found_and_logs_the_attempt(parts):
    d = distill.Distiller(parts, lambda prompt: json.dumps([ITEM, {"content": "User prefers dark themes", "type": "semantic", "domain": "preferences"}]))
    stored = d.distill("long conversation", owner_id="me", agent_id="a1")
    assert [m["memory_type"] for m in stored] == ["procedural", "semantic"] and all(m["agent_id"] == "a1" for m in stored)
    assert parts.search("dark themes", owner_id="me")[0]["domain"] == "preferences"


@pytestmark_flow
def test_an_unreachable_model_is_an_error_but_a_model_with_nothing_to_say_is_not(parts):
    def down(prompt):
        raise ConnectionError("model server is off")

    with pytest.raises(distill.ExtractionFailed):
        distill.Distiller(parts, down).distill("hello", owner_id="me")
    assert distill.Distiller(parts, lambda p: "[]").distill("small talk", owner_id="me") == []


@pytestmark_flow
def test_a_shorter_cut_is_tried_when_the_first_attempt_fails(parts):
    seen = []

    def flaky(prompt):
        seen.append(len(prompt))
        if len(seen) == 1:
            raise TimeoutError("slow")
        return json.dumps([ITEM])

    assert len(distill.Distiller(parts, flaky).extract("x" * 6000)) == 1
    assert seen[0] > seen[1]


@pytestmark_flow
def test_queued_conversations_cost_no_model_call_and_a_failed_one_stays_queued(parts):
    calls = []
    healthy = {"up": False}

    def llm(prompt):
        calls.append(prompt)
        if not healthy["up"]:
            raise ConnectionError("off")
        return json.dumps([ITEM])

    d = distill.Distiller(parts, llm)
    q = d.queue("we fixed the HassTurnOff issue today", owner_id="me", agent_id="a1", source_device="phone")
    assert q["id"] and calls == []                                               # queueing never calls the model
    assert d.search_pending("me", "what about HassTurnOff")[0]["source_device"] == "phone"
    assert d.process_pending() == {"rows_examined": 1, "memories_stored": 0, "errors": 1}
    assert len(parts.store.pending()) == 1                                       # still queued, not lost
    healthy["up"] = True
    assert d.process_pending() == {"rows_examined": 1, "memories_stored": 1, "errors": 0}
    assert parts.store.pending() == [] and d.search_pending("me", "HassTurnOff") == []


@pytestmark_flow
def test_extraction_requires_an_owner(parts):
    d = distill.Distiller(parts, lambda p: "[]")
    with pytest.raises(ValueError, match="owner_id"):
        d.distill("x", owner_id="")
    with pytest.raises(ValueError, match="owner_id"):
        d.queue("x", owner_id=" ")
