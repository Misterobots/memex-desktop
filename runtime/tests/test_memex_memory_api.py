"""The memory HTTP API, exercised the way the app and the harness call it."""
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


if not _import_cleanly("chromadb", "mempalace.embedding", "mempalace.config", "fastapi", "httpx"):
    pytest.skip("needs chromadb, mempalace >= 3.10, fastapi and httpx", allow_module_level=True)
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

import numpy as np  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from memex_memory.api import create_app  # noqa: E402
from memex_memory.distill import Distiller  # noqa: E402
from memex_memory.embedder import GemmaEmbedder  # noqa: E402
from memex_memory.kg import KnowledgeGraph  # noqa: E402
from memex_memory.lane import PalaceLane  # noqa: E402
from memex_memory.memories import MemoryService  # noqa: E402
from memex_memory.service import PalaceService  # noqa: E402
from memex_memory.store import Store  # noqa: E402

ITEM = {"content": "The router fallback must never name a host", "type": "procedural", "domain": "architecture"}


def bag(texts, is_query):
    out = []
    for t in texts:
        v = np.zeros(768, dtype=np.float32)
        for w in t.lower().replace("?", "").replace(".", " ").split():
            v[hash(w) % 768] += 1.0
        out.append(v / max(1e-9, float(np.linalg.norm(v))))
    return out


@pytest.fixture
def env(tmp_path, monkeypatch):
    from mempalace import embedding as up
    before, e0 = dict(up._EF_CACHE), os.environ.get("MEMPALACE_EMBEDDING_MODEL")
    monkeypatch.setenv("MEMPALACE_PALACE_PATH", str(tmp_path / "palace"))
    monkeypatch.setenv("MEMPALACE_CONFIG_DIR", str(tmp_path / "config"))
    state = {"llm": lambda prompt: json.dumps([ITEM])}
    lane = PalaceLane(max_pending_writes=2)
    palace, store = PalaceService(GemmaEmbedder(embed_fn=bag), lane=lane), Store(tmp_path / "s.sqlite")
    mem = MemoryService(palace, store)
    graph_answer = json.dumps({"entities": [{"label": "Docker", "type": "tool"}, {"label": "agent_runtime", "type": "project"}],
                               "relations": [{"source": "agent_runtime", "relation": "uses", "target": "Docker"}]})
    state["graph_llm"] = lambda prompt: graph_answer
    client = TestClient(create_app(mem, Distiller(mem, lambda p: state["llm"](p)), KnowledgeGraph(store, lambda p: state["graph_llm"](p))))
    yield client, state, palace
    palace.close(); store.close()
    up._EF_CACHE.clear(); up._EF_CACHE.update(before)
    if e0 is None:
        os.environ.pop("MEMPALACE_EMBEDDING_MODEL", None)
    else:
        os.environ["MEMPALACE_EMBEDDING_MODEL"] = e0


def post(client, content="the harness keeps sessions in sqlite", **kw):
    body = {"content": content, "owner_id": "me", "domain": "coding", "agent_id": "a1", **kw}
    return client.post("/v1/memories", json=body)


def test_health_and_the_store_search_stats_cycle(env):
    client, _, _ = env
    assert client.get("/health").json()["status"] == "ok"
    made = post(client).json()
    assert made["owner_id"] == "me" and made["id"]
    hits = client.post("/v1/memories/search", json={"query": "where are sessions kept", "owner_id": "me"}).json()
    assert hits[0]["id"] == made["id"] and hits[0]["score"] is not None
    assert client.get("/v1/memories/stats").json()["total"] == 1
    assert client.get(f"/v1/memories/{made['id']}").json()["access_count"] == 1


def test_writes_without_an_owner_or_text_are_a_400_and_an_unknown_id_a_404(env):
    client, _, _ = env
    assert client.post("/v1/memories", json={"content": "x"}).status_code == 400
    assert client.post("/v1/memories", json={"content": "  ", "owner_id": "me"}).status_code == 400
    assert client.get("/v1/memories/nope").status_code == 404
    assert client.delete("/v1/memories/nope").status_code == 404
    assert client.patch("/v1/memories/nope?actor_id=me", json={"content": "x"}).status_code == 404


def test_patch_needs_an_actor_and_leaves_an_audit_trail(env):
    client, _, _ = env
    made = post(client).json()
    assert client.patch(f"/v1/memories/{made['id']}", json={"content": "y"}).status_code == 422          # actor_id is required
    edited = client.patch(f"/v1/memories/{made['id']}?actor_id=me", json={"content": "sessions live in postgres"}).json()
    assert edited["content"] == "sessions live in postgres"
    log = client.get(f"/v1/memories/{made['id']}/audit").json()
    assert [a["action"] for a in log] == ["edited", "created"] and log[0]["actor_id"] == "me"
    assert client.delete(f"/v1/memories/{made['id']}?actor_id=me").json() == {"status": "deleted", "id": made["id"]}
    assert client.post("/v1/memories/search", json={"query": "sessions", "owner_id": "me"}).json() == []


def test_extract_stores_distilled_memories_and_503s_when_the_model_is_down(env):
    client, state, _ = env
    got = client.post("/v1/extract", json={"conversation": "we decided no host names in fallbacks", "owner_id": "me", "agent_id": "a1"})
    assert got.status_code == 200 and got.json()[0]["memory_type"] == "procedural"

    def down(prompt):
        raise ConnectionError("off")

    state["llm"] = down
    r = client.post("/v1/extract", json={"conversation": "another talk", "owner_id": "me"})
    assert r.status_code == 503 and r.headers["retry-after"] == "5"
    assert client.post("/v1/extract", json={"conversation": "x"}).status_code == 400


def test_the_queue_round_trip_over_http(env):
    client, state, _ = env
    q = client.post("/v1/extract/queue", json={"conversation": "printer firmware talk", "owner_id": "me", "source_device": "laptop"}).json()
    assert q["id"] and q["queued_at"]
    found = client.get("/v1/extract/pending/search", params={"owner_id": "me", "query": "what about the printer firmware"}).json()
    assert found[0]["source_device"] == "laptop"
    assert client.post("/v1/extract/process_pending").json() == {"rows_examined": 1, "memories_stored": 1, "errors": 0}
    assert client.get("/v1/extract/pending/search", params={"owner_id": "me", "query": "printer firmware"}).json() == []


def test_team_scratchpad_upsert_list_search_clear(env):
    client, _, _ = env
    client.post("/v1/team/t1", json={"key": "plan", "value": "ship the loadout first", "author_agent": "a"})
    client.post("/v1/team/t1", json={"key": "plan", "value": "ship the memory service first", "author_agent": "b"})
    client.post("/v1/team/t1", json={"key": "blocker", "value": "waiting on the embedder"})
    rows = client.get("/v1/team/t1").json()
    assert {r["key"]: r["value"] for r in rows} == {"plan": "ship the memory service first", "blocker": "waiting on the embedder"}
    assert [r["key"] for r in client.post("/v1/team/t1/search", json={"query": "embedder"}).json()] == ["blocker"]
    assert client.post("/v1/team/t1/search", json={"query": "zzz"}).json() == []
    assert client.delete("/v1/team/t1").json() == {"status": "cleared", "team_id": "t1", "deleted": 2}


def test_a_busy_palace_is_a_503_with_retry_after_so_callers_can_queue_instead_of_hanging(env, monkeypatch):
    client, _, palace = env
    from memex_memory.lane import LaneFull

    def busy(*a, **k):
        raise LaneFull("64 writes already waiting for the palace")

    monkeypatch.setattr(palace, "add", busy)
    r = post(client)
    assert r.status_code == 503 and r.headers["retry-after"] == "5" and "waiting" in r.json()["detail"]


def test_entity_extraction_listing_and_graph_over_http(env):
    client, state, _ = env
    post(client, "agent_runtime runs in docker")
    r = client.post("/v1/entities/extract", params={"owner_id": "me"})
    assert r.status_code == 200 and r.json()["entities_created"] == 2 and r.json()["relations_created"] == 1
    assert {e["label"] for e in client.get("/v1/entities", params={"owner_id": "me"}).json()} == {"Docker", "agent_runtime"}
    g = client.get("/v1/palace/graph", params={"owner_id": "me", "mode": "entity"}).json()
    assert g["mode"] == "entity" and len(g["graph"]["nodes"]) == 2 and len(g["graph"]["edges"]) == 1 and g["analysis"]["stats"]["node_count"] == 2
    html = client.get("/v1/palace/graph", params={"owner_id": "me", "format": "html"})
    assert html.status_code == 200 and "text/html" in html.headers["content-type"]
    assert client.get("/v1/palace/graph", params={"mode": "similarity"}).status_code == 501


def test_entity_extraction_with_the_model_down_is_a_503_and_needs_an_owner(env):
    client, state, _ = env
    post(client, "something to extract from")

    def down(prompt):
        raise ConnectionError("off")

    state["graph_llm"] = down
    r = client.post("/v1/entities/extract", params={"owner_id": "me"})
    assert r.status_code == 503 and r.headers["retry-after"] == "5"
    assert client.post("/v1/entities/extract", params={"owner_id": "  "}).status_code == 400
