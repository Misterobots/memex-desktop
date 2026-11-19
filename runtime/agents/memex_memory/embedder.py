"""EmbeddingGemma 2 (text tower) as a Chroma embedding function, for upstream MemPalace.

Chosen on measured quality (THIRD_PARTY_REVIEW.md, 3b and 3c): on the user's real memories and on long
technical passages it found the right memory more often than MiniLM and than the nomic model that ran
before, with an advantage that grows with passage length. It runs in-process on the CPU: no Ollama, no GPU.

Two things upstream's built-in options cannot do, and this class does:
  * Asymmetric prefixes. Questions and stored passages are embedded differently
    ("task: search result | query: ..." versus "title: none | text: ..."), which measured 3 to 6 points
    better than one symmetric prefix. Chroma routes searches through ``embed_query`` and writes through
    ``__call__``, so the distinction survives all the way from the search box to the model.
  * A plain-folder model load. Upstream's own EmbeddingGemma loader fails on Windows with onnxruntime 1.30
    because the model data is reached through Hugging Face cache links.

All model work goes through an EmbeddingScheduler (one worker, questions before documents, bounded
backlog); see scheduler.py for why. The model is fetched on first use, from a pinned revision.
"""
from __future__ import annotations

import logging
import os
import threading
from pathlib import Path
from typing import Callable, Optional, Sequence

import numpy as np
from chromadb.api.types import EmbeddingFunction

from .scheduler import EmbeddingScheduler

logger = logging.getLogger("memex.memory.embedder")

MODEL_REPO = "onnx-community/embeddinggemma-2-ONNX"
# Pinned so every install embeds identically; bump deliberately and re-embed (see identity()).
MODEL_REVISION = "daa72c51243991dfcaf9f9137d2c573d8f7790c0"
MODEL_FILE = "model_q4.onnx"                 # 174 MB; int8 (313 MB) measured no better, fp32 is 1.08 GB
PREFIX_SCHEME = "retrieval-asymmetric-v1"
QUERY_PREFIX = "task: search result | query: "
DOCUMENT_PREFIX = "title: none | text: "
# For deciding what kind of thing a sentence is (the intent router). Measured against the retrieval prefixes and
# the sentence-similarity prefix on the router's own exemplars: best accuracy (see runtime/tests/test_router_embedding.py).
CLASSIFICATION_PREFIX = "task: classification | query: "
NATIVE_DIM = 768
MAX_TOKENS = 512                             # chunks are ~200 tokens at upstream's 800-character default


def default_model_dir() -> Path:
    base = os.environ.get("MEMEX_MODELS_DIR")
    return Path(base) / "embeddinggemma-2" if base else Path.home() / ".memex" / "models" / "embeddinggemma-2"


def ensure_model(model_dir: Path) -> Path:
    """Fetch the model into a plain folder (not the HF cache) if it is not there. On-demand, pinned."""
    wanted = [model_dir / "onnx" / MODEL_FILE, model_dir / "onnx" / f"{MODEL_FILE}_data", model_dir / "tokenizer.json"]
    if all(p.exists() for p in wanted):
        return model_dir
    from huggingface_hub import snapshot_download
    logger.info("fetching %s@%s into %s", MODEL_REPO, MODEL_REVISION[:8], model_dir)
    snapshot_download(
        MODEL_REPO, revision=MODEL_REVISION, local_dir=str(model_dir),
        allow_patterns=["tokenizer.json", "tokenizer_config.json", "config.json", "config_sentence_transformers.json",
                        f"onnx/{MODEL_FILE}", f"onnx/{MODEL_FILE}_data"],
    )
    return model_dir


class _OnnxModel:
    """The text tower. The graph also demands image/video/audio features; text-only passes empty rows."""

    def __init__(self, model_dir: Path, threads: int) -> None:
        import onnxruntime as ort
        from tokenizers import Tokenizer
        self.tok = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
        self.tok.enable_padding()
        self.tok.enable_truncation(max_length=MAX_TOKENS)
        so = ort.SessionOptions()
        so.intra_op_num_threads = max(0, threads)
        self.session = ort.InferenceSession(str(model_dir / "onnx" / MODEL_FILE), so, providers=["CPUExecutionProvider"])
        self.inputs = {i.name: i for i in self.session.get_inputs()}

    def __call__(self, texts: Sequence[str]) -> np.ndarray:
        enc = self.tok.encode_batch(list(texts))
        feed = {
            "input_ids": np.array([e.ids for e in enc], dtype=np.int64),
            "attention_mask": np.array([e.attention_mask for e in enc], dtype=np.int64),
        }
        for name, spec in self.inputs.items():
            if name not in feed:
                feed[name] = np.zeros([0 if isinstance(d, str) else d for d in spec.shape], dtype=np.float32)
        return self.session.run(["sentence_embedding"], feed)[0]


_ACTIVE: dict = {}      # dim -> the embedder the service installed; see build_from_config


class _Prefixed(str):
    """A text that already carries its task prefix, so ``_embed`` must not add the retrieval one."""


_SHARED: Optional["GemmaEmbedder"] = None
_SHARED_LOCK = threading.Lock()


class GemmaEmbedder(EmbeddingFunction):
    """Chroma EmbeddingFunction: ``__call__`` embeds passages, ``embed_query`` embeds questions."""

    def __init__(
        self,
        model_dir: Optional[str | Path] = None,
        *,
        dim: int = NATIVE_DIM,
        threads: int = 4,
        embed_fn: Optional[Callable[[Sequence[str], bool], Sequence[Sequence[float]]]] = None,
        **scheduler_kwargs,
    ) -> None:
        if dim not in (128, 256, 384, 512, 768):
            raise ValueError("dim must be one of 128, 256, 384, 512, 768 (Matryoshka sizes)")
        self._dim = dim
        self._threads = threads
        self._model_dir = Path(model_dir) if model_dir else default_model_dir()
        self._model: Optional[_OnnxModel] = None
        self._load_lock = threading.Lock()
        self._sched = EmbeddingScheduler(embed_fn or self._embed, **scheduler_kwargs)

    # ── the model call, run by the scheduler's single worker ──────────────────
    def _load(self) -> _OnnxModel:
        if self._model is None:
            with self._load_lock:
                if self._model is None:
                    self._model = _OnnxModel(ensure_model(self._model_dir), self._threads)
        return self._model

    def _embed(self, texts: Sequence[str], is_query: bool) -> list:
        prefix = QUERY_PREFIX if is_query else DOCUMENT_PREFIX
        raw = self._load()([t if isinstance(t, _Prefixed) else prefix + t for t in texts])
        v = np.asarray(raw, dtype=np.float32)[:, : self._dim]          # Matryoshka truncation
        v = v / np.clip(np.linalg.norm(v, axis=1, keepdims=True), 1e-9, None)
        return list(v)

    # ── Chroma's protocol ─────────────────────────────────────────────────────
    def __call__(self, input):  # noqa: A002 — Chroma passes `input`
        return [np.asarray(v, dtype=np.float32) for v in self._sched.embed_documents(list(input))]

    def embed_query(self, input):  # noqa: A002
        return [np.asarray(v, dtype=np.float32) for v in self._sched.embed_queries(list(input))]

    def embed_classification(self, texts: Sequence[str], timeout: Optional[float] = None) -> list:
        """Vectors for comparing sentences by what they ask for, not for finding passages. Same model, same worker as
        Memory, in the short-question lane so a routing call is never queued behind a bulk memory write."""
        return [np.asarray(v, dtype=np.float32)
                for v in self._sched.embed_queries([_Prefixed(CLASSIFICATION_PREFIX + t) for t in texts], timeout)]

    @staticmethod
    def name() -> str:
        return "memex-embeddinggemma2"

    def get_config(self) -> dict:
        return {"dim": self._dim, "model_file": MODEL_FILE, "revision": MODEL_REVISION, "prefix_scheme": PREFIX_SCHEME}

    @staticmethod
    def build_from_config(config: dict) -> "GemmaEmbedder":
        """Chroma calls this ~10 times per read or write, only to (de)serialise collection config. Hand back the
        installed instance (one model, one worker) rather than a new one that could load its own copy of the model."""
        dim = int(config.get("dim", NATIVE_DIM))
        active = _ACTIVE.get(dim)
        return active if active is not None else GemmaEmbedder(dim=dim)

    @staticmethod
    def shared(threads: Optional[int] = None) -> "GemmaEmbedder":
        """The one embedder for this process. Memory and the intent router both use it, so there is one copy of
        the model and one worker thread rather than two competing for the same CPU."""
        global _SHARED
        with _SHARED_LOCK:
            if _SHARED is None:
                _SHARED = GemmaEmbedder(threads=threads if threads is not None else int(os.environ.get("MEMEX_MEMORY_THREADS", "4")))
            return _SHARED

    def make_active(self) -> None:
        _ACTIVE[self._dim] = self

    def default_space(self):
        return "cosine"

    def supported_spaces(self):
        return ["cosine", "l2", "ip"]

    # ── what a stored palace must remember about the vectors in it ────────────
    def identity(self) -> dict:
        """Vectors from a different model, revision, dimension or prefix scheme are not comparable."""
        return {"model": f"{MODEL_REPO}:{MODEL_FILE}", "revision": MODEL_REVISION, "dim": self._dim, "prefix_scheme": PREFIX_SCHEME}

    def stats(self) -> dict:
        return self._sched.stats()

    def close(self) -> None:
        if _ACTIVE.get(self._dim) is self:
            del _ACTIVE[self._dim]
        self._sched.close()
