"""Memories: the behaviour the rest of Memex already knows, on top of the palace and the sidecar store.

A memory is a sidecar record (id, type, domain, owner, agent, team, metadata, access count, audit trail) plus a
palace entry holding its text and vector. This class keeps the two in step:

  create  palace first, then record; if the record cannot be written the entry is taken back out
  search  meaning-based search in the palace, then the records, then the filters (owner, agent, team, type,
          domain), then the access counts; over-fetches so filtering still fills the page
  update  text and filing changes go to the palace (re-embedded); everything else is record-only; audited
  delete  both sides; audited

Filing: wing is the memory's project (metadata.project) or its domain; room is its memory type, the same
mapping the migration uses, so imported and new memories sit side by side.

Search results carry ``score`` (palace similarity) and keep ``wing``/``hall``/``room`` in the shape the app reads.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from .migrate import _meta, _slug
from .service import PalaceService
from .store import DuplicateMemory, Store, new_id

logger = logging.getLogger("memex.memory.memories")

OVERFETCH = 6              # palace hits fetched per result wanted, so post-filtering still fills the page
MAX_PALACE_HITS = 100      # upstream's own cap on one search

# The palace viewer's halls, kept for the app's existing view.
HALL_FOR_TYPE = {"semantic": "hall_facts", "episodic": "hall_events", "procedural": "hall_advice",
                 "preference": "hall_preferences", "discovery": "hall_discoveries"}


class NotFound(Exception):
    pass


class WriteRejected(RuntimeError):
    """The palace refused or failed a write; nothing was recorded."""


def filing(domain: str, memory_type: str, metadata: dict) -> tuple:
    return _slug(metadata.get("project") or domain, "general"), _slug(memory_type, "memory")


def present(rec: dict, score: Optional[float] = None) -> dict:
    """A record in the shape callers read (MemoryOut)."""
    meta = rec.get("metadata") or {}
    return {
        "id": rec["id"], "content": rec["content"], "memory_type": rec["memory_type"], "domain": rec["domain"],
        "agent_id": rec["agent_id"], "team_id": rec["team_id"], "owner_id": rec["owner_id"], "metadata": meta,
        "created_at": rec["created_at"], "access_count": rec["access_count"], "score": score,
        "wing": meta.get("wing") or rec["wing"], "hall": meta.get("hall") or HALL_FOR_TYPE.get(rec["memory_type"]),
        "room": meta.get("room") or rec["room"],
    }


class MemoryService:
    def __init__(self, palace: PalaceService, store: Store) -> None:
        self.palace, self.store = palace, store

    # ── create ────────────────────────────────────────────────────────────────
    def create(self, content: str, *, owner_id: str, memory_type: str = "semantic", domain: str = "general",
               agent_id: Optional[str] = None, team_id: Optional[str] = None, metadata: Optional[dict] = None,
               actor_id: str = "", id: Optional[str] = None, created_at: Optional[str] = None, access_count: int = 0,
               pinned: bool = False, timeout: Optional[float] = None) -> dict:
        owner_id = (owner_id or "").strip()
        content = (content or "").strip()
        if not owner_id:
            raise ValueError("owner_id is required for memory writes")
        if not content:
            raise ValueError("content is empty")
        metadata = metadata or {}
        wing, room = filing(domain, memory_type, metadata)
        existing = self.store.find_identity(owner_id, wing, room, content)
        if existing is not None:                       # the same memory twice is one memory
            return present(existing)
        rec_id = id or new_id()
        res = self.palace.add(wing, room, content, source=rec_id, added_by=agent_id or owner_id, timeout=timeout)
        if not (isinstance(res, dict) and res.get("success")):
            raise WriteRejected(str(res)[:300])
        drawer_id = res.get("drawer_id")
        try:
            rec = self.store.insert_memory(
                id=rec_id, drawer_id=drawer_id, content=content, owner_id=owner_id, wing=wing, room=room, memory_type=memory_type,
                domain=domain, agent_id=agent_id, team_id=team_id, metadata=metadata, created_at=created_at,
                access_count=access_count, pinned=pinned)
        except DuplicateMemory as dup:                 # lost a race with an identical write
            return present(dup.existing)
        except Exception:
            if drawer_id:                              # keep the two sides in step
                try:
                    self.palace.delete(drawer_id)
                except Exception as e:                 # noqa: BLE001
                    logger.warning("could not take back palace entry %s: %s", drawer_id, e)
            raise
        self.store.add_audit(rec_id, "created", actor_id or agent_id or owner_id, new_content=content)
        return present(rec)

    # ── search ────────────────────────────────────────────────────────────────
    def search(self, query: str, *, owner_id: Optional[str] = None, agent_id: Optional[str] = None,
               team_id: Optional[str] = None, memory_type: Optional[str] = None, domain: Optional[str] = None,
               limit: int = 10, timeout: Optional[float] = None) -> list:
        limit = max(1, min(int(limit), 100))
        hits = self.palace.search(query, min(MAX_PALACE_HITS, limit * OVERFETCH), timeout=timeout).get("results", [])
        best: dict = {}
        for h in hits:                                  # a long memory is several chunks; keep its best one
            src = h.get("source_file")
            if src and src not in best:
                best[src] = h
        records = self.store.memories_by_ids(list(best))
        out, ids = [], []
        for src, h in best.items():
            rec = records.get(src)
            if rec is None:
                continue
            if owner_id and rec["owner_id"] != owner_id: continue
            if agent_id and rec["agent_id"] != agent_id: continue
            if team_id and rec["team_id"] != team_id: continue
            if memory_type and rec["memory_type"] != memory_type: continue
            if domain and rec["domain"] != domain: continue
            out.append(present(rec, score=round(float(h.get("similarity") or 0.0), 4)))
            ids.append(src)
            if len(out) >= limit:
                break
        self.store.bump_access(ids)
        return out

    # ── read / update / delete ────────────────────────────────────────────────
    def get(self, memory_id: str) -> dict:
        rec = self.store.get_memory(memory_id)
        if rec is None:
            raise NotFound(memory_id)
        return present(rec)

    def update(self, memory_id: str, *, content: Optional[str] = None, memory_type: Optional[str] = None,
               domain: Optional[str] = None, metadata: Optional[dict] = None, pinned: Optional[bool] = None,
               actor_id: str = "anonymous", timeout: Optional[float] = None) -> dict:
        rec = self.store.get_memory(memory_id)
        if rec is None:
            raise NotFound(memory_id)
        changed: dict = {}
        fields: dict = {}
        if content is not None and content.strip() != rec["content"]:
            changed["content"] = {"old": rec["content"], "new": content.strip()}
            fields["content"] = content.strip()
        if memory_type is not None and memory_type != rec["memory_type"]:
            changed["memory_type"] = {"old": rec["memory_type"], "new": memory_type}
            fields["memory_type"] = memory_type
        if domain is not None and domain != rec["domain"]:
            changed["domain"] = {"old": rec["domain"], "new": domain}
            fields["domain"] = domain
        if metadata is not None:
            changed["metadata"] = {"old": rec["metadata"], "new": metadata}
            fields["metadata"] = metadata
        if pinned is not None and pinned != rec["pinned"]:
            changed["pinned"] = {"old": rec["pinned"], "new": pinned}
            fields["pinned"] = pinned
        if not changed:
            return present(rec)
        merged = {**rec, **fields}
        wing, room = filing(merged["domain"], merged["memory_type"], merged["metadata"])
        palace_args: dict = {}
        if "content" in fields:
            palace_args["content"] = fields["content"]
        if (wing, room) != (rec["wing"], rec["room"]):
            palace_args.update(wing=wing, room=room)
            fields.update(wing=wing, room=room)
        if palace_args and rec["drawer_id"]:
            res = self.palace.update(rec["drawer_id"], timeout=timeout, **palace_args)
            if not (isinstance(res, dict) and res.get("success")):
                raise WriteRejected(str(res)[:300])
        updated = self.store.update_memory(memory_id, **fields)
        self.store.add_audit(memory_id, "edited", actor_id, previous_content=rec["content"], new_content=updated["content"], changed_fields=changed)
        return present(updated)

    def delete(self, memory_id: str, *, actor_id: str = "anonymous", timeout: Optional[float] = None) -> dict:
        rec = self.store.get_memory(memory_id)
        if rec is None:
            raise NotFound(memory_id)
        if rec["drawer_id"]:
            res = self.palace.delete(rec["drawer_id"], timeout=timeout)
            if not (isinstance(res, dict) and res.get("success")) and "not found" not in str(res).lower():
                raise WriteRejected(str(res)[:300])
        self.store.delete_memory(memory_id)
        self.store.add_audit(memory_id, "deleted", actor_id, previous_content=rec["content"])
        return {"status": "deleted", "id": memory_id}

    def audit(self, memory_id: str) -> list:
        return self.store.audit_for(memory_id)

    def stats(self) -> dict:
        return self.store.stats()
