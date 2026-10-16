"""The intent router embeds with EmbeddingGemma 2 (the same model as Memory) instead of nomic-embed-text over Ollama.

Pure behaviour is tested with fakes. The measurement that justifies the model and the thresholds runs only when the
model files are present (MEMEX_TEST_MODEL_DIR), like the embedder suite, so this file needs no download.
"""
import ast
import os
import sys
import types

import numpy as np
import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))


def _import_chromadb_cleanly():
    """agents/grpc shadows the real grpcio that chromadb needs; see test_memex_memory_embedder.py."""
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

import router_embedding as rembed  # noqa: E402
from memex_memory import embedder as emb  # noqa: E402


# ── threshold ────────────────────────────────────────────────────────────────
def test_confidence_threshold_defaults_and_accepts_an_override(monkeypatch):
    monkeypatch.delenv("ROUTER_EMBED_THRESHOLD", raising=False)
    assert rembed.confidence_threshold() == 0.80
    monkeypatch.setenv("ROUTER_EMBED_THRESHOLD", "0.7")
    assert rembed.confidence_threshold() == 0.7
    for bad in ("", "abc", "0", "-1", "1.5"):
        monkeypatch.setenv("ROUTER_EMBED_THRESHOLD", bad)
        assert rembed.confidence_threshold() == 0.80


# ── choosing an intent ───────────────────────────────────────────────────────
EXEMPLARS = {"CODE": [[1.0, 0.0], [0.9, 0.1]], "IMAGE": [[0.0, 1.0], [0.1, 0.9]]}


def test_choose_answers_only_when_confident_and_clearly_ahead():
    intent, sim, margin = rembed.choose([1.0, 0.0], EXEMPLARS, 0.80)
    assert intent == "CODE" and sim > 0.9 and margin > 0.5
    # equidistant from both: the margin is too narrow, so the LLM router decides
    assert rembed.choose([1.0, 1.0], EXEMPLARS, 0.50)[0] is None
    # clear winner but below the floor
    assert rembed.choose([1.0, 0.0], EXEMPLARS, 0.999)[0] is None
    assert rembed.choose([1.0, 0.0], {}, 0.5) == (None, 0.0, 0.0)


# ── the shared embedder ──────────────────────────────────────────────────────
class FakeModel:
    def __init__(self):
        self.seen = []

    def __call__(self, texts):
        self.seen.append(list(texts))
        return np.ones((len(texts), emb.NATIVE_DIM), dtype=np.float32)


def make_embedder(monkeypatch, tmp_path):
    embedder = emb.GemmaEmbedder(model_dir=tmp_path)
    model = FakeModel()
    monkeypatch.setattr(embedder, "_load", lambda: model)
    return embedder, model


def test_each_kind_of_text_gets_its_own_prefix_exactly_once(monkeypatch, tmp_path):
    embedder, model = make_embedder(monkeypatch, tmp_path)
    embedder(["a passage"])
    embedder.embed_query(["a question"])
    embedder.embed_classification(["build me a script"])
    embedder.close()
    assert model.seen == [
        [emb.DOCUMENT_PREFIX + "a passage"],
        [emb.QUERY_PREFIX + "a question"],
        [emb.CLASSIFICATION_PREFIX + "build me a script"],
    ]


def test_classification_vectors_are_unit_length_and_full_size(monkeypatch, tmp_path):
    embedder, _ = make_embedder(monkeypatch, tmp_path)
    (vector,) = embedder.embed_classification(["hello"])
    embedder.close()
    assert vector.shape == (emb.NATIVE_DIM,)
    assert abs(float(np.linalg.norm(vector)) - 1.0) < 1e-5


def test_one_embedder_is_shared_by_memory_and_the_router(monkeypatch):
    monkeypatch.setattr(emb, "_SHARED", None)
    first = emb.GemmaEmbedder.shared()
    assert emb.GemmaEmbedder.shared() is first
    first.close()


def test_router_embed_uses_the_shared_embedder_and_reports_unavailability(monkeypatch):
    calls = []

    class Stub:
        def embed_classification(self, texts, timeout=None):
            calls.append((list(texts), timeout))
            return [np.array([0.6, 0.8], dtype=np.float32) for _ in texts]

    monkeypatch.setattr(emb.GemmaEmbedder, "shared", staticmethod(lambda threads=None: Stub()))
    assert rembed.embed(["x"], timeout=3.0) == [[pytest.approx(0.6), pytest.approx(0.8)]]
    assert calls == [(["x"], 3.0)]

    class Broken:
        def embed_classification(self, texts, timeout=None):
            raise RuntimeError("model missing")

    monkeypatch.setattr(emb.GemmaEmbedder, "shared", staticmethod(lambda threads=None: Broken()))
    assert rembed.embed(["x"]) is None   # the LLM router then decides; routing never fails because of the embedder


def test_the_router_no_longer_depends_on_ollama_or_nomic():
    source = open(os.path.join(_AGENTS, "semantic_router.py"), encoding="utf8").read()
    assert "nomic" not in source.split("# Embedding-based classifier")[1].split("# SemanticRouter")[0].replace("nomic model", "")
    assert "/api/embed" not in source


# ── the measurement behind the model choice and the threshold ────────────────
MODEL_DIR = os.environ.get("MEMEX_TEST_MODEL_DIR")


@pytest.mark.skipif(not MODEL_DIR, reason="set MEMEX_TEST_MODEL_DIR to the EmbeddingGemma 2 folder to run the measurement")
def test_leave_one_out_on_the_router_exemplars_keeps_accuracy_and_answers_only_correct_inputs():
    tree = ast.parse(open(os.path.join(_AGENTS, "semantic_router.py"), encoding="utf8").read())
    exemplars = None
    for node in tree.body:
        target = node.targets[0] if isinstance(node, ast.Assign) else getattr(node, "target", None)
        if getattr(target, "id", "") == "_EXEMPLARS":
            exemplars = ast.literal_eval(node.value)
    assert exemplars
    items = [(intent, text) for intent, texts in exemplars.items() for text in texts]
    embedder = emb.GemmaEmbedder(model_dir=MODEL_DIR)
    vectors = [list(map(float, v)) for v in embedder.embed_classification([t for _, t in items])]
    embedder.close()

    correct = 0
    answered = []
    for i, (intent, _) in enumerate(items):
        others = {}
        for j, (other_intent, _) in enumerate(items):
            if j != i:
                others.setdefault(other_intent, []).append(vectors[j])
        # winner by the router's own rule, ignoring the floor, for accuracy
        winner, sim, margin = rembed.choose(vectors[i], others, threshold=0.0, min_margin=0.0)
        correct += winner == intent
        decided, _, _ = rembed.choose(vectors[i], others, rembed.DEFAULT_CONFIDENCE)
        if decided is not None:
            answered.append(decided == intent)

    accuracy = correct / len(items)
    # Measured 2026-10-15 on 50 exemplars: Gemma (classification prefix) 84% vs nomic 72%.
    assert accuracy >= 0.80, f"winner accuracy fell to {accuracy:.0%}"
    assert all(answered), "the embedding tier answered an input with the wrong intent"
