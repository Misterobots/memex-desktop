"""Mounting the memory service on a host app: namespaced routes, no collisions, switch-off, clean shutdown."""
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


if not _import_cleanly("chromadb", "mempalace.embedding", "mempalace.config", "fastapi", "httpx", "networkx"):
    pytest.skip("needs chromadb, mempalace >= 3.10, fastapi, httpx and networkx", allow_module_level=True)
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

import numpy as np  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from memex_memory.embedder import GemmaEmbedder  # noqa: E402
from memex_memory.mount import mount_memory  # noqa: E402


def bag(texts, is_query):
    out = []
    for t in texts:
        v = np.zeros(768, dtype=np.float32)
        for w in t.lower().replace("?", "").replace(".", " ").split():
            v[hash(w) % 768] += 1.0
        out.append(v / max(1e-9, float(np.linalg.norm(v))))
    return out


@pytest.fixture
def clean_env(monkeypatch):
    from mempalace import embedding as up
    before, e0 = dict(up._EF_CACHE), os.environ.get("MEMPALACE_EMBEDDING_MODEL")
    for k in ("MEMPALACE_PALACE_PATH", "MEMPALACE_CONFIG_DIR", "MEMEX_MEMORY_ENABLED"):
        monkeypatch.delenv(k, raising=False)
    yield
    up._EF_CACHE.clear(); up._EF_CACHE.update(before)
    if e0 is None:
        os.environ.pop("MEMPALACE_EMBEDDING_MODEL", None)
    else:
        os.environ["MEMPALACE_EMBEDDING_MODEL"] = e0


def host_app():
    app = FastAPI()

    @app.get("/health")
    def own_health():
        return {"status": "ok", "service": "the host"}

    return app


def test_the_service_lives_under_its_prefix_and_leaves_the_hosts_routes_alone(tmp_path, clean_env):
    app = host_app()
    answer = json.dumps([{"content": "Mount memory under a prefix", "type": "procedural", "domain": "architecture"}])
    assert mount_memory(app, embedder=GemmaEmbedder(embed_fn=bag), data_dir=tmp_path / "mem", llm=lambda p: answer) is not None
    with TestClient(app) as client:
        assert client.get("/health").json()["service"] == "the host"
        h = client.get("/memory/health").json()
        assert h["service"] == "mempalace" and h["memories"] == 0 and h["embedder"]["dim"] == 768 and "pending_writes" in h["lane"]
        made = client.post("/memory/v1/memories", json={"content": "the harness keeps sessions in sqlite", "owner_id": "me"}).json()
        hits = client.post("/memory/v1/memories/search", json={"query": "where are sessions kept", "owner_id": "me"}).json()
        assert hits[0]["id"] == made["id"]
        assert client.post("/memory/v1/extract", json={"conversation": "x", "owner_id": "me"}).json()[0]["memory_type"] == "procedural"
        assert client.get("/memory/v1/memories/stats").json()["total"] == 2
        assert client.get("/memory/v1/entities", params={"owner_id": "me"}).json() == []
    assert (tmp_path / "mem" / "sidecar.sqlite").exists() and (tmp_path / "mem" / "palace").exists()


def test_it_can_be_switched_off(tmp_path, clean_env, monkeypatch):
    monkeypatch.setenv("MEMEX_MEMORY_ENABLED", "0")
    app = host_app()
    assert mount_memory(app, embedder=GemmaEmbedder(embed_fn=bag), data_dir=tmp_path / "mem") is None
    with TestClient(app) as client:
        assert client.get("/memory/health").status_code == 404
    assert not (tmp_path / "mem").exists()


def test_a_second_start_finds_the_first_runs_memories(tmp_path, clean_env):
    for run in range(2):
        app = host_app()
        mount_memory(app, embedder=GemmaEmbedder(embed_fn=bag), data_dir=tmp_path / "mem", llm=lambda p: "[]")
        with TestClient(app) as client:
            if run == 0:
                client.post("/memory/v1/memories", json={"content": "this must survive a restart", "owner_id": "me"})
            else:
                assert client.get("/memory/health").json()["memories"] == 1
                assert client.post("/memory/v1/memories/search", json={"query": "survive a restart", "owner_id": "me"}).json()[0]["content"].startswith("this must")
        from memex_memory import palace
        palace.uninstall()


def test_the_data_folder_comes_from_the_environment(tmp_path, clean_env, monkeypatch):
    monkeypatch.setenv("MEMEX_MEMORY_DIR", str(tmp_path / "from-env"))
    mount_memory(host_app(), embedder=GemmaEmbedder(embed_fn=bag), llm=lambda p: "[]")
    assert (tmp_path / "from-env" / "sidecar.sqlite").exists()
