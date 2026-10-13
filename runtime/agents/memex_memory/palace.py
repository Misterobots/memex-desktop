"""Plugging our embedder into upstream MemPalace.

Upstream offers two ways to choose an embedder: a built-in name, or an OpenAI-compatible URL. Neither fits:
the built-in EmbeddingGemma loader fails on Windows and uses one symmetric prefix, and a URL cannot tell a
question from a stored passage (upstream's client sends both identically), which is exactly the distinction
that measured 3 to 6 points of retrieval quality.

So there are two small hooks into upstream internals, both verified against REQUIRED_MEMPALACE:

  1. ``mempalace.embedding._EF_CACHE``: we register our embedding function under a model name of our own, so
     every part of upstream that asks for "the embedder" gets ours. The model name encodes the model
     revision, dimension and quantisation, so upstream's identity check (model name + vector size, recorded
     on the palace) refuses to mix vectors from a different embedder.
  2. ``EmbeddingCollection.query``: upstream's search embeds the question through the same call it uses for
     stored passages, which would silently drop the question prefix. We send questions through
     ``embed_query`` instead. (Found by a test that failed: upstream returned the right answer, but the
     question lane had not been used.)

Both are guarded: ``install_embedder`` verifies hook 1 immediately and raises if upstream did not return our
object; hook 2 is covered by a test and by ``query_lane_in_use``, a runtime check the service runs after its
first search, so a future upstream change degrades loudly, not quietly.
"""
from __future__ import annotations

import logging
import os
from typing import Optional

from .embedder import GemmaEmbedder

logger = logging.getLogger("memex.memory.palace")

REQUIRED_MEMPALACE = "3.10.0"     # the version the hooks below were verified against

_ACTIVE: dict = {"embedder": None}
_ORIGINAL: dict = {}
_ENV_WE_SET: list = []

# Upstream re-ranks vector hits with a keyword (BM25) score, 0.6 / 0.4 by default. Measured on the user's 619
# real memories (THIRD_PARTY_REVIEW.md 3e), with 150 paraphrased questions and 150 exact-term queries:
#   0.6/0.4  paraphrased MRR 0.32, exact-terms 0.90      1.0/0.0  paraphrased 0.67, exact-terms 0.75
#   0.95/0.05 paraphrased 0.58, exact-terms 0.88  <- best average, keeps name and identifier lookups working
# A user's own MEMPALACE_HYBRID_* setting always wins.
RETRIEVAL_BLEND = {"MEMPALACE_HYBRID_VECTOR_WEIGHT": "0.95", "MEMPALACE_HYBRID_BM25_WEIGHT": "0.05"}


class EmbedderHookError(RuntimeError):
    pass


def model_name_for(embedder: GemmaEmbedder) -> str:
    ident = embedder.identity()
    quant = ident["model"].rsplit(":", 1)[-1].replace("model_", "").replace(".onnx", "")
    return f"memex-embeddinggemma2-{quant}-d{ident['dim']}-{ident['revision'][:8]}"


def _route_questions_through_the_query_lane() -> None:
    try:
        from mempalace.backends import embedding_wrapper as wrapper
    except ImportError as e:
        raise EmbedderHookError(f"upstream's embedding wrapper is missing (version drift?): {e}") from e
    cls = wrapper.EmbeddingCollection
    if "query" not in _ORIGINAL:
        _ORIGINAL["query"] = cls.query
    original = _ORIGINAL["query"]

    def query(self, *, query_texts=None, query_embeddings=None, **kwargs):
        embedder = _ACTIVE["embedder"]
        if embedder is not None and query_texts is not None and query_embeddings is None:
            texts = [query_texts] if isinstance(query_texts, str) else list(query_texts)
            query_embeddings = [v.tolist() for v in embedder.embed_query(texts)]
            query_texts = None
        return original(self, query_texts=query_texts, query_embeddings=query_embeddings, **kwargs)

    cls.query = query


def install_embedder(embedder: GemmaEmbedder, device: Optional[str] = None) -> str:
    """Make upstream MemPalace use ``embedder`` for everything. Returns the model name now configured."""
    try:
        from mempalace import embedding as upstream
        from mempalace import version as upstream_version
    except ImportError as e:      # pragma: no cover - environment problem, say so plainly
        raise EmbedderHookError(f"upstream mempalace >= {REQUIRED_MEMPALACE} is not installed: {e}") from e

    name = model_name_for(embedder)
    os.environ["MEMPALACE_EMBEDDING_MODEL"] = name          # read by upstream's config on every lookup
    from mempalace.config import MempalaceConfig
    providers, _ = upstream._resolve_providers(device or MempalaceConfig().embedding_device, name)
    upstream._EF_CACHE[(name, tuple(providers))] = embedder

    got = upstream.get_embedding_function()
    if got is not embedder:
        raise EmbedderHookError(
            "upstream mempalace did not return the registered embedder. Its embedder cache has probably "
            f"changed; the hooks were verified against mempalace {REQUIRED_MEMPALACE}, "
            f"installed: {getattr(upstream_version, '__version__', 'unknown')}."
        )
    if upstream.current_model_name() != name:
        raise EmbedderHookError(f"upstream reports embedder {upstream.current_model_name()!r}, expected {name!r}")

    for key, value in RETRIEVAL_BLEND.items():
        if key not in os.environ:
            os.environ[key] = value
            _ENV_WE_SET.append(key)
    _ACTIVE["embedder"] = embedder
    embedder.make_active()
    _route_questions_through_the_query_lane()

    installed = getattr(upstream_version, "__version__", None)
    if installed and installed != REQUIRED_MEMPALACE:
        logger.warning("mempalace %s installed; the embedder hooks were verified against %s", installed, REQUIRED_MEMPALACE)
    logger.info("upstream MemPalace now embeds with %s", name)
    return name


def uninstall() -> None:
    """Undo the query-lane hook (tests, and a clean shutdown). The embedder cache entry is left to the caller."""
    _ACTIVE["embedder"] = None
    while _ENV_WE_SET:
        os.environ.pop(_ENV_WE_SET.pop(), None)
    if "query" in _ORIGINAL:
        from mempalace.backends import embedding_wrapper as wrapper
        wrapper.EmbeddingCollection.query = _ORIGINAL.pop("query")


def reset_session_cache(upstream_server) -> None:
    """Forget upstream's cached palace connection, so the next call opens the palace now configured.

    Upstream caches its Chroma client and collection in module globals and only notices a change by looking at
    the database file it already has open. Pointed at a different palace in the same process, its first write
    went to the previous palace (found by a test: 80 of 81 entries in the new palace). One palace per process is
    the normal case; this makes a restart-free relocation, and every test, safe.
    """
    for name in ("_client_cache", "_collection_cache", "_collection_cache_backend", "_collection_cache_palace", "_collection_open_error"):
        if hasattr(upstream_server, name):
            setattr(upstream_server, name, None)
    for name in ("_palace_db_inode", "_palace_db_mtime"):
        if hasattr(upstream_server, name):
            setattr(upstream_server, name, 0 if name.endswith("inode") else 0.0)
    try:
        upstream_server._force_chroma_cache_reset()
    except Exception as e:      # noqa: BLE001 - a missing helper means upstream changed; the caches above are still cleared
        logger.warning("could not reset chromadb's shared cache: %s", e)


def query_lane_in_use(embedder: GemmaEmbedder, queries_before: int) -> bool:
    """Runtime canary: after a search, did any text actually take the question lane?"""
    return embedder.stats()["query_texts"] > queries_before
