"""Which embedder the runtime's text-comparison features use, chosen by ``MEMEX_EMBEDDER``.

    MEMEX_EMBEDDER unset or "gemma"      EmbeddingGemma 2, bundled, in-process (the default)
    MEMEX_EMBEDDER="ollama:<model>"      any embedding model served by Ollama, for example "ollama:nomic-embed-text"

The desktop writes this variable from Settings. Today it governs the intent router. Memory is deliberately NOT
governed by it: a memory palace remembers the model that embedded it, and vectors from a different model are not
comparable, so Memory stays on EmbeddingGemma 2 until a re-embedding migration exists. Adding another consumer
means calling ``current().embed_classification`` (or growing the provider with document/query methods); nothing
else in this module is specific to the router.
"""
from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass
from typing import Optional

logger = logging.getLogger("memex.embedding")

GEMMA = "gemma"
_OLLAMA_PREFIX = "ollama:"
# Models that expect a task prefix on the text; the rest get none. Prefixes come from each model's own card.
_OLLAMA_PREFIXES = {"nomic-embed-text": "classification: "}
_SAFE_MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$")


@dataclass(frozen=True)
class EmbedderSpec:
    kind: str                   # "gemma" or "ollama"
    model: Optional[str] = None

    @property
    def label(self) -> str:
        return "EmbeddingGemma 2" if self.kind == GEMMA else f"Ollama {self.model}"

    def __str__(self) -> str:
        return GEMMA if self.kind == GEMMA else f"{_OLLAMA_PREFIX}{self.model}"


def parse(value: Optional[str]) -> EmbedderSpec:
    """The embedder named by a setting. Anything unrecognised is the default, never an error: routing must not fail."""
    text = (value or "").strip()
    if text.lower().startswith(_OLLAMA_PREFIX):
        model = text[len(_OLLAMA_PREFIX):].strip()
        if _SAFE_MODEL.match(model):
            return EmbedderSpec("ollama", model)
        logger.warning("Ignoring MEMEX_EMBEDDER=%r: not a usable Ollama model name", value)
    return EmbedderSpec(GEMMA)


def configured() -> EmbedderSpec:
    return parse(os.environ.get("MEMEX_EMBEDDER"))


class OllamaEmbedding:
    """Embeds with a model served by Ollama (``/api/embed``). Nothing is installed or pulled here."""

    def __init__(self, model: str, host: Optional[str] = None) -> None:
        self.model = model
        self.host = (host or os.environ.get("EMBED_HOST") or os.environ.get("OLLAMA_HOST") or "http://localhost:11434").rstrip("/")
        self._prefix = _OLLAMA_PREFIXES.get(model.split(":")[0], "")

    def identity(self) -> dict:
        return {"provider": "ollama", "model": self.model, "host": self.host, "prefix": self._prefix}

    def embed_classification(self, texts, timeout: Optional[float] = None) -> list:
        import requests
        response = requests.post(
            f"{self.host}/api/embed",
            json={"model": self.model, "input": [self._prefix + t for t in texts]},
            timeout=timeout or 8.0,
        )
        response.raise_for_status()
        vectors = response.json().get("embeddings")
        if not vectors or len(vectors) != len(texts):
            raise RuntimeError(f"Ollama returned {0 if not vectors else len(vectors)} embeddings for {len(texts)} texts")
        return vectors


def provider_for(spec: EmbedderSpec):
    """The object that embeds for ``spec``. EmbeddingGemma is the one shared with Memory (one model, one worker)."""
    if spec.kind == "ollama" and spec.model:
        return OllamaEmbedding(spec.model)
    from memex_memory.embedder import GemmaEmbedder
    return GemmaEmbedder.shared()


def current():
    return provider_for(configured())
