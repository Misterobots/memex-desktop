"""Embedding tier of the intent router, on the same EmbeddingGemma 2 that Memory uses.

One model for the whole runtime: no Ollama round trip, no separate embedding model to keep installed for
routing, and the vectors come from the shared in-process embedder (one copy of the model, one worker).

The thresholds were set by leave-one-out on the router's own exemplar bank (runtime/tests/test_router_embedding.py
documents the measurement): with the classification prefix, EmbeddingGemma picked the right intent 84% of the
time against 72% for the nomic model this replaced, and a similarity floor of 0.80 answered only inputs it got
right. Anything below the floor, or too close to the runner-up, still falls through to the LLM router.
"""
from __future__ import annotations

import logging
import math
import os
from typing import Optional

logger = logging.getLogger("Router")

DEFAULT_CONFIDENCE = 0.80   # minimum average cosine similarity to an intent's exemplars to trust the embedding tier
MIN_MARGIN = 0.04           # the winner must lead the runner-up by at least this much


def confidence_threshold() -> float:
    """Overridable per install: ROUTER_EMBED_THRESHOLD, a number between 0 and 1."""
    raw = os.getenv("ROUTER_EMBED_THRESHOLD", "").strip()
    try:
        value = float(raw)
        if 0.0 < value <= 1.0:
            return value
    except ValueError:
        pass
    return DEFAULT_CONFIDENCE


def embed(texts: list[str], timeout: float = 8.0) -> Optional[list[list[float]]]:
    """EmbeddingGemma 2 vectors for routing, or None when the model is not available (the LLM router then decides)."""
    try:
        from memex_memory.embedder import GemmaEmbedder
        vectors = GemmaEmbedder.shared().embed_classification(texts, timeout=timeout)
        return [[float(x) for x in vector] for vector in vectors]
    except Exception as error:
        logger.debug("[Router] Embedding unavailable: %s", error)
        return None


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(x * x for x in b))
    return 0.0 if norm_a == 0 or norm_b == 0 else dot / (norm_a * norm_b)


def choose(
    vector: list[float],
    exemplars: dict[str, list[list[float]]],
    threshold: float,
    min_margin: float = MIN_MARGIN,
) -> tuple[Optional[str], float, float]:
    """The intent whose exemplars are most similar on average, if it is confident and clearly ahead.

    Returns (intent or None, best similarity, margin over the runner-up)."""
    best_intent: Optional[str] = None
    best = 0.0
    second = 0.0
    for intent, vectors in exemplars.items():
        if not vectors:
            continue
        average = sum(cosine(vector, other) for other in vectors) / len(vectors)
        if average > best:
            second, best, best_intent = best, average, intent
        elif average > second:
            second = average
    margin = best - second
    if best_intent is None or best < threshold or margin < min_margin:
        return None, best, margin
    return best_intent, best, margin
