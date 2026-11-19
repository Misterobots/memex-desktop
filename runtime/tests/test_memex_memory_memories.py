"""MemoryService end to end: sidecar record + palace entry stay in step through create, search, edit, delete."""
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


if not _import_cleanly("chromadb", "mempalace.embedding", "mempalace.config"):
    pytest.skip("needs chromadb and mempalace >= 3.10; run with the pinned version", allow_module_level=True)
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

import numpy as np  # noqa: E402
from memex_memory.embedder import GemmaEmbedder  # noqa: E402
from memex_memory.memories import MemoryService, NotFound  # noqa: E402
from memex_memory.service import PalaceService  # noqa: E402
from memex_memory.store import Store  # noqa: E402


def bag(texts, is_query):
    out = []
    for t in texts:
        v = np.zeros(768, dtype=np.float32)
        for w in t.lower().replace("?", "").replace(".", " ").replace(":", " ").split():
            v[hash(w) % 768] += 1.0
        out.append(v / max(1e-9, float(np.linalg.norm(v))))
    return out


@pytest.fixture
def mem(tmp_path, monkeypatch):
    from mempalace import embedding as up
    before, env = dict(up._EF_CACHE), os.environ.get("MEMPALACE_EMBEDDING_MODEL")
    monkeypatch.setenv("MEMPALACE_PALACE_PATH", str(tmp_path / "palace"))
    monkeypatch.setenv("MEMPALACE_CONFIG_DIR", str(tmp_path / "config"))
    palace = PalaceService(GemmaEmbedder(embed_fn=bag))
    store = Store(tmp_path / "sidecar.sqlite")
    yield MemoryService(palace, store)
    palace.close()
    store.close()
    up._EF_CACHE.clear(); up._EF_CACHE.update(before)
    if env is None:
        os.environ.pop("MEMPALACE_EMBEDDING_MODEL", None)
    else:
        os.environ["MEMPALACE_EMBEDDING_MODEL"] = env


def test_create_then_search_returns_the_record_in_the_shape_callers_read(mem):
    made = mem.create("the harness keeps sessions in sqlite", owner_id="me", memory_type="semantic", domain="coding", agent_id="a1")
    assert made["id"] and made["owner_id"] == "me" and made["memory_type"] == "semantic" and made["access_count"] == 0
    hits = mem.search("where does the harness keep sessions", owner_id="me")
    assert hits[0]["id"] == made["id"] and hits[0]["score"] > 0
    assert hits[0]["wing"] == "coding" and hits[0]["room"] == "semantic" and hits[0]["hall"] == "hall_facts"
    assert mem.get(made["id"])["access_count"] == 1                    # a search counts as an access


def test_an_owner_is_required_and_empty_text_is_refused(mem):
    with pytest.raises(ValueError, match="owner_id"):
        mem.create("something", owner_id="  ")
    with pytest.raises(ValueError, match="empty"):
        mem.create("   ", owner_id="me")


def test_the_same_memory_twice_is_one_memory(mem):
    a = mem.create("cats sleep on warm laptops", owner_id="me", domain="general")
    b = mem.create("cats sleep on warm laptops", owner_id="me", domain="general")
    assert a["id"] == b["id"] and mem.stats()["total"] == 1
    assert mem.create("cats sleep on warm laptops", owner_id="someone-else", domain="general")["id"] != a["id"]


def test_filters_by_owner_agent_team_type_and_domain_still_fill_the_page(mem):
    for i in range(6):
        mem.create(f"queue note {i} about locks", owner_id="other", agent_id="x", domain="coding")
    mine = mem.create("queue note mine about locks", owner_id="me", agent_id="a1", team_id="t1", memory_type="procedural", domain="devops")
    assert [h["id"] for h in mem.search("queue locks", owner_id="me", limit=3)] == [mine["id"]]
    assert mem.search("queue locks", owner_id="me", agent_id="nobody") == []
    assert mem.search("queue locks", team_id="t1")[0]["id"] == mine["id"]
    assert mem.search("queue locks", memory_type="procedural", domain="devops")[0]["id"] == mine["id"]
    assert len(mem.search("queue locks", owner_id="other", limit=4)) == 4


def test_editing_the_text_re_embeds_and_audits(mem):
    m = mem.create("the printer is in the garage", owner_id="me")
    edited = mem.update(m["id"], content="the 3d printer lives in the basement", actor_id="me")
    assert edited["content"].startswith("the 3d printer")
    assert mem.search("basement printer", owner_id="me")[0]["id"] == m["id"]
    log = mem.audit(m["id"])
    assert [a["action"] for a in log] == ["edited", "created"]
    assert log[0]["previous_content"] == "the printer is in the garage" and "content" in log[0]["changed_fields"]


def test_changing_type_or_domain_refiles_it_and_an_unchanged_edit_is_a_noop(mem):
    m = mem.create("prefer dark themes", owner_id="me", memory_type="semantic", domain="general")
    moved = mem.update(m["id"], memory_type="preference", domain="preferences")
    assert moved["room"] == "preference" and moved["wing"] == "preferences" and moved["hall"] == "hall_preferences"
    assert mem.search("dark themes", owner_id="me")[0]["id"] == m["id"]
    assert len(mem.audit(m["id"])) == 2
    mem.update(m["id"], memory_type="preference")
    assert len(mem.audit(m["id"])) == 2


def test_delete_removes_both_sides_and_keeps_the_audit_trail(mem):
    m = mem.create("temporary note about tea", owner_id="me")
    assert mem.delete(m["id"], actor_id="me") == {"status": "deleted", "id": m["id"]}
    with pytest.raises(NotFound):
        mem.get(m["id"])
    assert mem.search("tea", owner_id="me") == []
    assert [a["action"] for a in mem.audit(m["id"])] == ["deleted", "created"]
    with pytest.raises(NotFound):
        mem.delete(m["id"])


def test_stats_count_by_type_and_domain(mem):
    mem.create("fact one", owner_id="me", memory_type="semantic", domain="coding")
    mem.create("fact two", owner_id="me", memory_type="semantic", domain="coding")
    mem.create("rule one", owner_id="me", memory_type="procedural", domain="devops")
    s = mem.stats()
    assert s["total"] == 3
    assert {(b["type"], b["domain"], b["count"]) for b in s["breakdown"]} == {("semantic", "coding", 2), ("procedural", "devops", 1)}


def test_a_project_in_metadata_files_the_memory_under_that_wing(mem):
    m = mem.create("deploy uses docker compose", owner_id="me", domain="devops", metadata={"project": "Memex Core"})
    assert m["wing"] == "memex-core"


def test_a_failed_record_write_takes_the_palace_entry_back_out(mem, monkeypatch):
    def boom(**kw):
        raise RuntimeError("disk full")
    monkeypatch.setattr(mem.store, "insert_memory", boom)
    with pytest.raises(RuntimeError, match="disk full"):
        mem.create("this should not linger", owner_id="me")
    assert mem.palace.status()["total_drawers"] == 0


def test_adopt_keeps_original_ids_owners_dates_and_counts_and_can_be_repeated(mem):
    from memex_memory import migrate
    rows = [
        {"id": "orig-1", "content": "printers need a heated bed", "memory_type": "semantic", "domain": "visual", "agent_id": "None",
         "team_id": "None", "owner_id": "me", "metadata": "{'project': 'Prints'}", "created_at": "2026-01-02T03:04:05+00:00", "access_count": "9"},
        {"id": "orig-2", "content": "keep prompts short", "memory_type": "procedural", "domain": "coding", "agent_id": "qwen-code",
         "team_id": "None", "owner_id": "hash-owner", "metadata": "{}", "created_at": "2026-02-03T00:00:00+00:00", "access_count": "0"},
        {"id": "orig-3", "content": "keep prompts short", "memory_type": "procedural", "domain": "coding", "agent_id": "qwen-code",
         "team_id": "None", "owner_id": "hash-owner", "metadata": "{}", "created_at": "2026-02-04T00:00:00+00:00", "access_count": "0"},
    ]
    plan = migrate.plan(rows)
    first = migrate.adopt(mem, plan)
    assert first == {"stored": 2, "skipped_already_there": 0, "failed": []}
    one = mem.get("orig-1")
    assert one["owner_id"] == "me" and one["created_at"].startswith("2026-01-02") and one["access_count"] == 9 and one["wing"] == "prints"
    assert mem.get("orig-2")["owner_id"] == "hash-owner" and mem.get("orig-2")["agent_id"] == "qwen-code"
    assert mem.search("heated bed printers", owner_id="me")[0]["id"] == "orig-1"
    assert mem.search("heated bed printers", owner_id="hash-owner") == [] or mem.search("heated bed printers", owner_id="hash-owner")[0]["id"] != "orig-1"
    assert migrate.adopt(mem, plan) == {"stored": 0, "skipped_already_there": 2, "failed": []}         # a re-run adds nothing
    assert mem.stats()["total"] == 2


def test_adopt_reports_a_memory_with_no_owner_instead_of_inventing_one(mem):
    from memex_memory import migrate
    plan = migrate.plan([{"id": "x1", "content": "orphan", "memory_type": "semantic", "domain": "general", "owner_id": "None", "metadata": "{}"}])
    out = migrate.adopt(mem, plan)
    assert out["stored"] == 0 and out["failed"][0][0] == "x1" and "owner_id" in out["failed"][0][1]
    assert migrate.adopt(mem, plan, default_owner="me")["stored"] == 1
