"""Moving the existing Memex memories into a palace.

``plan`` is pure and read-only: it decides, for every memory, the wing, room and text it will be stored under,
and reports what will not be stored one-for-one (exact duplicates, empty text, text longer than the embedder
reads). ``run`` then writes a plan through a PalaceService. The original id travels with every entry (as its
source), so a migrated memory can always be traced back, and a re-run skips what is already there.

Mapping (chosen on the real data, 690 memories):
  wing = the memory's project (metadata), else its domain          -> where a person would look for it
  room = the memory type (semantic, procedural, episodic, ...)
  added_by = the agent that wrote it
The fields upstream has no place for (owner, team, pinned, access count, full metadata) are kept in the
sidecar store, keyed by the same original id; they are returned in the plan so that store can be filled.
"""
from __future__ import annotations

import ast
import hashlib
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Optional

# Longer than this is cut by the embedder (MAX_TOKENS 512 at ~4 characters a token); stored whole, embedded cut.
EMBEDDED_CHARS = 2000


def _slug(value: Any, fallback: str) -> str:
    s = re.sub(r"[^a-z0-9_-]+", "-", str(value or "").strip().lower()).strip("-")
    return s[:48] or fallback


def _meta(raw: Any) -> dict:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip().startswith("{"):
        try:
            v = ast.literal_eval(raw)
            return v if isinstance(v, dict) else {}
        except (ValueError, SyntaxError):
            return {}
    return {}


def _clean(v: Any) -> Optional[str]:
    return None if v in (None, "", "None", "null") else str(v)


@dataclass
class Item:
    original_id: str
    wing: str
    room: str
    text: str
    added_by: str
    sidecar: dict = field(default_factory=dict)       # what upstream cannot hold


@dataclass
class Plan:
    items: list = field(default_factory=list)
    duplicates: list = field(default_factory=list)    # (original_id, kept_original_id)
    empty: list = field(default_factory=list)
    longer_than_embedded: int = 0
    owners_consolidated: int = 0

    def summary(self) -> dict:
        wings: dict = {}
        for i in self.items:
            wings[i.wing] = wings.get(i.wing, 0) + 1
        return {"to_store": len(self.items), "duplicates_skipped": len(self.duplicates), "empty_skipped": len(self.empty),
                "longer_than_embedded": self.longer_than_embedded, "owners_consolidated": self.owners_consolidated, "wings": dict(sorted(wings.items(), key=lambda kv: -kv[1]))}


def plan(memories: Iterable[dict], *, consolidate_owners_into: Optional[str] = None) -> Plan:
    """Decide how every memory will be stored. With ``consolidate_owners_into``, every other owner (and a missing
    one) is folded into that owner before duplicates are compared, so a memory the same person wrote under a
    test-session id and under their own name is one memory. The old owner stays in the record's metadata
    (``migrated_from_owner``); nothing is deleted. Memories already owned by the target are planned first, so when
    two copies collapse it is the target's own that is kept."""
    out, seen = Plan(), {}
    memories = list(memories)
    if consolidate_owners_into:
        memories.sort(key=lambda m: _clean(m.get("owner_id")) != consolidate_owners_into)     # stable: target's own first
    for m in memories:
        mid, text = str(m.get("id", "")), (m.get("content") or "").strip()
        if not text:
            out.empty.append(mid)
            continue
        meta = _meta(m.get("metadata"))
        wing = _slug(meta.get("project") or _clean(m.get("domain")), "general")
        room = _slug(_clean(m.get("memory_type")), "memory")
        owner = _clean(m.get("owner_id")) or ""
        reowned = bool(consolidate_owners_into) and owner != consolidate_owners_into
        if reowned:
            if owner:
                meta = {**meta, "migrated_from_owner": owner}
            owner = consolidate_owners_into
        key = hashlib.sha1(f"{owner}\0{wing}\0{room}\0{text}".encode()).hexdigest()
        if key in seen:                     # one owner's identical memory twice is one memory (another owner's is not)
            out.duplicates.append((mid, seen[key]))
            continue
        seen[key] = mid
        out.owners_consolidated += reowned
        if len(text) > EMBEDDED_CHARS:
            out.longer_than_embedded += 1
        out.items.append(Item(
            original_id=mid, wing=wing, room=room, text=text, added_by=_clean(m.get("agent_id")) or "migration",
            sidecar={"memory_type": _clean(m.get("memory_type")), "domain": _clean(m.get("domain")),
                     "owner_id": owner or None, "team_id": _clean(m.get("team_id")), "metadata": meta,
                     "created_at": _clean(m.get("created_at")), "access_count": int(_clean(m.get("access_count")) or 0)},
        ))
    return out


def run(service, the_plan: Plan, *, progress: Optional[Callable[[int, int], None]] = None, timeout: float = 120.0) -> dict:
    """Write the plan through ``service`` (a PalaceService). Returns counts and the failures, never raises per item."""
    stored, failed = 0, []
    total = len(the_plan.items)
    for n, it in enumerate(the_plan.items, 1):
        try:
            r = service.add(it.wing, it.room, it.text, source=it.original_id, added_by=it.added_by, timeout=timeout)
            if isinstance(r, dict) and r.get("success"):
                stored += 1
            else:
                failed.append((it.original_id, str(r)[:200]))
        except Exception as e:      # noqa: BLE001 - one bad memory must not stop the rest
            failed.append((it.original_id, f"{type(e).__name__}: {e}"[:200]))
        if progress and (n % 50 == 0 or n == total):
            progress(n, total)
    return {"stored": stored, "failed": failed}


def adopt(memories, the_plan: Plan, *, default_owner: Optional[str] = None,
          progress: Optional[Callable[[int, int], None]] = None, timeout: float = 120.0) -> dict:
    """Write a plan into a MemoryService keeping each memory's original id, owner, dates and access count.
    Idempotent: a memory already present under its original id is skipped, so an interrupted run can be repeated.
    ``default_owner`` fills a missing owner (the service requires one); owners that are present are kept as they are."""
    stored = skipped = 0
    failed: list = []
    total = len(the_plan.items)
    for n, it in enumerate(the_plan.items, 1):
        sc = it.sidecar
        try:
            if memories.store.get_memory(it.original_id) is not None:
                skipped += 1
            else:
                memories.create(
                    it.text, owner_id=sc.get("owner_id") or default_owner or "", memory_type=sc.get("memory_type") or "semantic",
                    domain=sc.get("domain") or "general", agent_id=it.added_by if it.added_by != "migration" else None,
                    team_id=sc.get("team_id"), metadata=sc.get("metadata") or {}, id=it.original_id,
                    created_at=sc.get("created_at"), access_count=sc.get("access_count") or 0, actor_id="migration", timeout=timeout)
                stored += 1
        except Exception as e:      # noqa: BLE001 - one bad memory must not stop the rest
            failed.append((it.original_id, f"{type(e).__name__}: {e}"[:200]))
        if progress and (n % 50 == 0 or n == total):
            progress(n, total)
    return {"stored": stored, "skipped_already_there": skipped, "failed": failed}
