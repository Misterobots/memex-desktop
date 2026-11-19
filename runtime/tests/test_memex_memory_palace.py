"""The upstream hook: our embedder must be what upstream actually uses, with an identity that changes when
the embedder does. Uses a fake embedding function; no model download."""
import os
import sys

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))


def _import_cleanly(*modules):
    """Load third-party packages that need the real grpcio before agents/grpc (harness package) can shadow it."""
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
    pytest.skip("needs chromadb and mempalace >= 3.10 (older mempalace has no embedding module); run with the pinned version", allow_module_level=True)
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

import numpy as np  # noqa: E402
from memex_memory import palace  # noqa: E402
from memex_memory.embedder import GemmaEmbedder  # noqa: E402


def fake(texts, is_query):
    return [np.ones(768, dtype=np.float32) / np.sqrt(768) for _ in texts]


@pytest.fixture
def clean_upstream():
    from mempalace import embedding as up
    before, env = dict(up._EF_CACHE), os.environ.get("MEMPALACE_EMBEDDING_MODEL")
    yield up
    palace.uninstall()
    up._EF_CACHE.clear(); up._EF_CACHE.update(before)
    if env is None:
        os.environ.pop("MEMPALACE_EMBEDDING_MODEL", None)
    else:
        os.environ["MEMPALACE_EMBEDDING_MODEL"] = env


def test_upstream_hands_back_our_embedder(clean_upstream):
    e = GemmaEmbedder(embed_fn=fake)
    name = palace.install_embedder(e)
    assert clean_upstream.get_embedding_function() is e
    assert clean_upstream.current_model_name() == name
    e.close()


def test_the_model_name_changes_with_dimension_so_upstream_refuses_to_mix_vectors(clean_upstream):
    a, b = GemmaEmbedder(embed_fn=fake, dim=768), GemmaEmbedder(embed_fn=fake, dim=384)
    na, nb = palace.model_name_for(a), palace.model_name_for(b)
    a.close(); b.close()
    assert na != nb and "d768" in na and "d384" in nb and "q4" in na


def test_a_changed_upstream_is_a_loud_failure_not_a_silent_fallback(clean_upstream, monkeypatch):
    monkeypatch.setattr(clean_upstream, "get_embedding_function", lambda *a, **k: object())
    e = GemmaEmbedder(embed_fn=fake)
    with pytest.raises(palace.EmbedderHookError, match="did not return the registered embedder"):
        palace.install_embedder(e)
    e.close()


def test_a_palace_built_through_the_hook_stores_and_finds_by_meaning(clean_upstream, tmp_path, monkeypatch):
    """End to end through upstream's own tools, with a fake embedder: add, then search, in a temp palace."""
    monkeypatch.setenv("MEMPALACE_PALACE_PATH", str(tmp_path / "palace"))
    monkeypatch.setenv("MEMPALACE_CONFIG_DIR", str(tmp_path / "config"))
    vocab = {}

    def bag(texts, is_query):
        out = []
        for t in texts:
            v = np.zeros(768, dtype=np.float32)
            for w in t.lower().replace("?", "").split():
                v[vocab.setdefault(w, len(vocab) % 768)] += 1.0
            out.append(v / max(1e-9, float(np.linalg.norm(v))))
        return out

    e = GemmaEmbedder(embed_fn=bag)
    palace.install_embedder(e)
    from mempalace import mcp_server as m
    palace.reset_session_cache(m)      # upstream caches its connection in module globals; other tests used another palace
    assert m.tool_add_drawer("w", "r", "the harness stores sessions in sqlite", None, "test")["success"]
    assert m.tool_add_drawer("w", "r", "cats sleep on warm laptops", None, "test")["success"]
    hits = m.tool_search("where are sessions stored in sqlite", 1)["results"]
    assert "sqlite" in hits[0]["text"]
    assert e.stats()["query_texts"] >= 1, "a search must take the question lane, or the question prefix is lost"
    assert e.stats()["doc_texts"] >= 2
    assert palace.query_lane_in_use(e, 0)
    e.close()


def test_the_measured_retrieval_blend_is_applied_but_a_users_own_setting_wins(clean_upstream, monkeypatch):
    monkeypatch.delenv("MEMPALACE_HYBRID_VECTOR_WEIGHT", raising=False)
    monkeypatch.setenv("MEMPALACE_HYBRID_BM25_WEIGHT", "0.3")          # the user chose this one
    e = GemmaEmbedder(embed_fn=fake)
    palace.install_embedder(e)
    assert os.environ["MEMPALACE_HYBRID_VECTOR_WEIGHT"] == palace.RETRIEVAL_BLEND["MEMPALACE_HYBRID_VECTOR_WEIGHT"]
    assert os.environ["MEMPALACE_HYBRID_BM25_WEIGHT"] == "0.3"
    palace.uninstall()
    assert "MEMPALACE_HYBRID_VECTOR_WEIGHT" not in os.environ          # what we set, we take back
    assert os.environ["MEMPALACE_HYBRID_BM25_WEIGHT"] == "0.3"         # what the user set, we leave
    e.close()
