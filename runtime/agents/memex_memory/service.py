"""The one door to the palace: upstream MemPalace behind our embedder and our lane.

Everything that stores or finds a memory goes through ``PalaceService``. It owns the single embedding
worker (scheduler.py) and the single palace thread (lane.py), so any number of agent threads can call it at
once without ever calling upstream concurrently, which deadlocks it (THIRD_PARTY_REVIEW.md 3d).

Only the calls we have measured are wrapped here; the sidecar (memory types, owners, pinned, queue) and the
LLM distillation layer sit on top of this class.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from . import palace
from .embedder import GemmaEmbedder
from .lane import PalaceLane

logger = logging.getLogger("memex.memory.service")


class PalaceService:
    def __init__(self, embedder: GemmaEmbedder, *, lane: Optional[PalaceLane] = None, max_pending_writes: int = 64) -> None:
        self._embedder = embedder
        self._lane = lane or PalaceLane(max_pending_writes=max_pending_writes)
        palace.install_embedder(embedder)
        from mempalace import mcp_server as upstream      # after the embedder is registered and the env is set
        self._up = upstream
        palace.reset_session_cache(upstream)

    def add(self, wing: str, room: str, text: str, *, source: Optional[str] = None, added_by: str = "agent",
            timeout: Optional[float] = None) -> dict:
        """Store one memory. Blocks while the write backlog is full; raises LaneFull after ``timeout``."""
        return self._lane.write(self._up.tool_add_drawer, wing, room, text, source, added_by, timeout=timeout)

    def search(self, query: str, limit: int = 5, *, timeout: Optional[float] = None) -> dict:
        """Find memories by meaning. Served ahead of any queued write."""
        return self._lane.read(self._up.tool_search, query, limit, timeout=timeout)

    def delete(self, drawer_id: str, *, timeout: Optional[float] = None) -> dict:
        return self._lane.write(self._up.tool_delete_drawer, drawer_id, timeout=timeout)

    def update(self, drawer_id: str, *, content: Optional[str] = None, wing: Optional[str] = None,
               room: Optional[str] = None, timeout: Optional[float] = None) -> dict:
        """Change an entry's text (it is re-embedded) and/or where it is filed."""
        return self._lane.write(self._up.tool_update_drawer, drawer_id, content, wing, room, timeout=timeout)

    def status(self, *, timeout: Optional[float] = None) -> dict:
        return self._lane.read(self._up.tool_status, timeout=timeout)

    def stats(self) -> dict[str, Any]:
        return {"lane": self._lane.stats(), "embedder": self._embedder.stats(), "embedder_identity": self._embedder.identity()}

    def close(self) -> None:
        self._lane.close()
        palace.uninstall()
        self._embedder.close()
