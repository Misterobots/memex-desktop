"""Mount the memory service inside the harness.

    from memex_memory.mount import mount_memory
    mount_memory(app)            # serves /memory/health, /memory/v1/memories/search, /memory/v1/extract, ...

The router is mounted under ``/memory`` because the harness has its own ``/health`` and ``/v1/...`` routes; callers
that used to point at the MemPalace service switch by changing one base URL to ``http://<harness>/memory``.

Configuration (environment):
  MEMEX_MEMORY_DIR        where the palace, its config and the sidecar live          (default ~/.memex/memory)
  MEMEX_MODELS_DIR        where the embedding model is kept                           (default ~/.memex/models)
  MEMEX_MEMORY_THREADS    CPU threads the embedding model may use                     (default 4)
  MEMEX_MEMORY_MAX_WRITES writers allowed to wait for the palace before others are told to retry (default 64)
  MEMEX_EXTRACT_HOST / MEMEX_EXTRACT_MODEL   the model that distils conversations and builds the graph
                          (default OLLAMA_HOST or http://127.0.0.1:11434, and llama3.2:3b)
  MEMEX_MEMORY_ENABLED    "0" turns the mount off                                     (default on)

It is safe to call at start-up: heavy parts are lazy (the model loads on the first embedding, not here), and
anything that goes wrong is reported by exception to the caller, which decides whether the harness still starts.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any, Callable, Optional

logger = logging.getLogger("memex.memory.mount")


def memory_dir() -> Path:
    return Path(os.environ.get("MEMEX_MEMORY_DIR") or Path.home() / ".memex" / "memory")


def mount_memory(app, *, embedder=None, data_dir: Optional[Path] = None, llm: Optional[Callable[[str], str]] = None,
                 prefix: str = "/memory") -> Optional[Any]:
    """Build the service and include its router on ``app``. Returns the MemoryService, or None when disabled."""
    if os.environ.get("MEMEX_MEMORY_ENABLED", "1") == "0":
        logger.info("memory service disabled by MEMEX_MEMORY_ENABLED=0")
        return None
    data = Path(data_dir) if data_dir else memory_dir()
    data.mkdir(parents=True, exist_ok=True)
    os.environ["MEMPALACE_PALACE_PATH"] = str(data / "palace")
    os.environ["MEMPALACE_CONFIG_DIR"] = str(data / "config")

    from .api import build_router
    from .distill import Distiller, ollama_llm
    from .embedder import GemmaEmbedder
    from .kg import KnowledgeGraph
    from .memories import MemoryService
    from .service import PalaceService
    from .store import Store

    embedder = embedder or GemmaEmbedder(threads=int(os.environ.get("MEMEX_MEMORY_THREADS", "4")))
    palace = PalaceService(embedder, max_pending_writes=int(os.environ.get("MEMEX_MEMORY_MAX_WRITES", "64")))
    store = Store(data / "sidecar.sqlite")
    memories = MemoryService(palace, store)
    model = llm or ollama_llm()
    router = build_router(memories, Distiller(memories, model), KnowledgeGraph(store, model),
                          health_extra=lambda: {"embedder": embedder.identity(), "lane": palace.stats()["lane"]})
    app.include_router(router, prefix=prefix)

    def shutdown() -> None:
        palace.close()
        store.close()

    app.router.on_shutdown.append(shutdown)
    logger.info("memory service mounted at %s (data: %s)", prefix, data)
    return memories
