"""The embedder honours Chroma's protocol, keeps questions and passages apart, truncates and normalises
Matryoshka vectors, and states its identity. The ONNX model itself is exercised only when its files are
present (MEMEX_TEST_MODEL_DIR), so this suite needs no download."""
import os
import sys

import numpy as np
import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))


def _import_chromadb_cleanly():
    """agents/grpc is the harness's own package and shadows the real grpcio that chromadb needs. conftest puts
    agents/ first on the path for every test, so take it off just while chromadb loads (production appends
    the path and loads grpcio first)."""
    saved_path, saved_grpc = list(sys.path), {k: v for k, v in sys.modules.items() if k == "grpc" or k.startswith("grpc.")}
    sys.path[:] = [p for p in sys.path if os.path.abspath(p) != _AGENTS]
    for k in saved_grpc:
        sys.modules.pop(k, None)
    try:
        import chromadb  # noqa: F401
        return True
    except ImportError:
        return False
    finally:
        sys.path[:] = saved_path
        for k in [k for k in sys.modules if k == "grpc" or k.startswith("grpc.")]:
            sys.modules.pop(k, None)
        sys.modules.update(saved_grpc)


if not _import_chromadb_cleanly():
    pytest.skip("chromadb is not installed", allow_module_level=True)
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from memex_memory import embedder as emb  # noqa: E402


class Fake:
    """Records which lane each call used; vectors depend on the text so retrieval is checkable."""

    def __init__(self):
        self.calls = []

    def __call__(self, texts, is_query):
        self.calls.append(("query" if is_query else "doc", list(texts)))
        out = []
        for t in texts:
            v = np.zeros(768, dtype=np.float32)
            for w in t.lower().split():
                v[hash(w) % 768] += 1.0
            out.append(v / max(1e-9, float(np.linalg.norm(v))))
        return out


def make(**kw):
    fake = Fake()
    return emb.GemmaEmbedder(embed_fn=fake, **kw), fake


def test_documents_and_queries_use_different_paths():
    e, fake = make()
    e(["a stored passage"])
    e.embed_query(["a question"])
    assert [kind for kind, _ in fake.calls] == ["doc", "query"]
    e.close()


def test_chroma_routes_writes_to_call_and_searches_to_embed_query(tmp_path):
    import chromadb
    e, fake = make()
    col = chromadb.PersistentClient(path=str(tmp_path)).create_collection("memtest", embedding_function=e)
    col.add(ids=["1", "2"], documents=["the harness reads memory settings from the app config", "cats sleep on warm laptops"])
    hit = col.query(query_texts=["app config for the harness memory"], n_results=1)
    assert hit["ids"][0] == ["1"]
    kinds = [k for k, _ in fake.calls]
    assert kinds.count("doc") >= 1 and kinds.count("query") == 1
    e.close()


def test_matryoshka_truncation_gives_unit_vectors_of_the_requested_size():
    for dim in (128, 384, 768):
        e = emb.GemmaEmbedder(embed_fn=Fake(), dim=dim)
        v = e(["anything at all"])[0]
        e.close()
        assert v.shape == (768,)          # injected embed_fn is already final; real path truncates in _embed
    class Raw:
        def __call__(self, texts):
            return np.tile(np.arange(1, 769, dtype=np.float32), (len(texts), 1))
    e = emb.GemmaEmbedder(dim=256)
    e._model = Raw()
    out = e._embed(["x", "y"], False)
    e.close()
    assert len(out) == 2 and out[0].shape == (256,) and abs(float(np.linalg.norm(out[0])) - 1.0) < 1e-5


def test_the_real_prefixes_are_applied_per_lane():
    seen = {}
    class Raw:
        def __call__(self, texts):
            seen["texts"] = list(texts)
            return np.ones((len(texts), 768), dtype=np.float32)
    e = emb.GemmaEmbedder()
    e._model = Raw()
    e._embed(["why"], True)
    assert seen["texts"] == ["task: search result | query: why"]
    e._embed(["because"], False)
    assert seen["texts"] == ["title: none | text: because"]
    e.close()


def test_identity_names_everything_that_makes_vectors_comparable():
    e, _ = make(dim=384)
    ident = e.identity()
    e.close()
    assert ident["dim"] == 384 and ident["revision"] == emb.MODEL_REVISION and ident["prefix_scheme"] == emb.PREFIX_SCHEME
    assert "embeddinggemma-2" in ident["model"]


def test_invalid_dimension_is_refused():
    with pytest.raises(ValueError):
        emb.GemmaEmbedder(embed_fn=Fake(), dim=500)


def test_config_round_trip_and_name():
    e, _ = make(dim=384)
    cfg = e.get_config()
    e.close()
    assert cfg["dim"] == 384 and emb.GemmaEmbedder.name() == "memex-embeddinggemma2"
    again = emb.GemmaEmbedder.build_from_config(cfg)
    assert again.identity()["dim"] == 384
    again.close()


@pytest.mark.skipif(not os.environ.get("MEMEX_TEST_MODEL_DIR"), reason="needs the ONNX model files")
def test_real_model_ranks_the_relevant_passage_first():
    e = emb.GemmaEmbedder(model_dir=os.environ["MEMEX_TEST_MODEL_DIR"], dim=768, threads=4)
    docs = ["Electron was chosen for the desktop shell because it can supervise a local process.",
            "Cats sleep on warm laptops and ignore deadlines.",
            "Postgres is replaced by an embedded SQLite file for the harness stores."]
    dv = np.stack(e(docs))
    q = np.stack(e.embed_query(["which database replaces Postgres?"]))
    e.close()
    assert int(np.argmax(q @ dv.T)) == 2
    assert abs(float(np.linalg.norm(dv[0])) - 1.0) < 1e-4


def test_rebuilding_from_config_returns_the_installed_instance_not_a_new_model():
    """Chroma calls build_from_config ~10x per read/write; each new instance used to leak a thread and could load its own model."""
    import threading
    e, _ = make()
    e.make_active()
    before = threading.active_count()
    again = [emb.GemmaEmbedder.build_from_config(e.get_config()) for _ in range(30)]
    assert all(a is e for a in again)
    assert threading.active_count() == before
    e.close()
    assert emb.GemmaEmbedder.build_from_config({"dim": 768}) is not e      # closed instances are never handed out
