"""The sidecar store: everything about a memory that upstream MemPalace has no place for.

Upstream holds the text and its vector (a "drawer"). This SQLite file holds the record the rest of Memex knows
a memory by: its id, type, domain, owner, agent, team, metadata, created time, access count, the audit trail,
the team scratchpad, and the queue of conversations waiting to be distilled into memories. A record points at
its drawer by ``drawer_id``; the drawer points back through its source (the record id).

Plain ``sqlite3`` behind one lock: the service has one writer lane anyway, and a memory store of thousands of
rows needs nothing more. Every method is short and synchronous.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS memories (
    id            TEXT PRIMARY KEY,
    drawer_id     TEXT,
    content       TEXT NOT NULL,
    memory_type   TEXT NOT NULL DEFAULT 'semantic',
    domain        TEXT NOT NULL DEFAULT 'general',
    agent_id      TEXT,
    team_id       TEXT,
    owner_id      TEXT NOT NULL,
    metadata      TEXT NOT NULL DEFAULT '{}',
    wing          TEXT NOT NULL,
    room          TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    access_count  INTEGER NOT NULL DEFAULT 0,
    pinned        INTEGER NOT NULL DEFAULT 0,
    entity_extracted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS memories_owner ON memories(owner_id);
CREATE INDEX IF NOT EXISTS memories_type_domain ON memories(memory_type, domain);
CREATE INDEX IF NOT EXISTS memories_drawer ON memories(drawer_id);
CREATE UNIQUE INDEX IF NOT EXISTS memories_identity ON memories(owner_id, wing, room, content);

CREATE TABLE IF NOT EXISTS audit (
    id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, action TEXT NOT NULL, actor_id TEXT NOT NULL,
    actor_role TEXT NOT NULL DEFAULT 'user', previous_content TEXT, new_content TEXT,
    changed_fields TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_memory ON audit(memory_id);

CREATE TABLE IF NOT EXISTS team_memory (
    id TEXT PRIMARY KEY, team_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
    author_agent TEXT, created_at TEXT NOT NULL, UNIQUE(team_id, key)
);

CREATE TABLE IF NOT EXISTS pending_extractions (
    id TEXT PRIMARY KEY, conversation TEXT NOT NULL, owner_id TEXT NOT NULL, agent_id TEXT, team_id TEXT,
    source_device TEXT, created_at TEXT NOT NULL, processed_at TEXT
);
CREATE INDEX IF NOT EXISTS pending_open ON pending_extractions(owner_id, processed_at);

CREATE TABLE IF NOT EXISTS entities (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, label TEXT NOT NULL, entity_type TEXT NOT NULL DEFAULT 'concept',
    memory_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entities_owner_label ON entities(owner_id, lower(label));

CREATE TABLE IF NOT EXISTS entity_relations (
    id TEXT PRIMARY KEY, source_id TEXT NOT NULL, target_id TEXT NOT NULL, relation_type TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1.0, evidence TEXT NOT NULL DEFAULT '[]', owner_id TEXT NOT NULL,
    UNIQUE(source_id, target_id, relation_type)
);
CREATE INDEX IF NOT EXISTS entity_relations_owner ON entity_relations(owner_id);

CREATE TABLE IF NOT EXISTS extraction_log (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, agent_id TEXT, memories_stored INTEGER NOT NULL,
    conversation_length INTEGER NOT NULL, created_at TEXT NOT NULL
);
"""

MEMORY_COLUMNS = ("id", "drawer_id", "content", "memory_type", "domain", "agent_id", "team_id", "owner_id",
                  "metadata", "wing", "room", "created_at", "access_count", "pinned")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return str(uuid.uuid4())


class DuplicateMemory(Exception):
    """A memory with the same owner, wing, room and text already exists."""

    def __init__(self, existing: dict) -> None:
        super().__init__(f"already stored as {existing['id']}")
        self.existing = existing


class Store:
    def __init__(self, path: str | Path = ":memory:") -> None:
        self._path = str(path)
        if self._path != ":memory:":
            Path(self._path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(self._path, check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        if self._path != ":memory:":
            self._db.execute("PRAGMA journal_mode=WAL")
        self._db.executescript(SCHEMA)

    def close(self) -> None:
        with self._lock:
            self._db.close()

    # ── helpers ───────────────────────────────────────────────────────────────
    def _one(self, sql: str, args: Iterable = ()) -> Optional[dict]:
        """First row of a query on the memories table, or None."""
        with self._lock:
            row = self._db.execute(sql, tuple(args)).fetchone()
        return self._memory(row) if row is not None else None

    @staticmethod
    def _memory(row: sqlite3.Row) -> dict:
        d = dict(row)
        d["metadata"] = json.loads(d.get("metadata") or "{}")
        d["pinned"] = bool(d.get("pinned"))
        return d

    # ── memories ──────────────────────────────────────────────────────────────
    def insert_memory(self, *, content: str, owner_id: str, wing: str, room: str, memory_type: str = "semantic",
                      domain: str = "general", agent_id: Optional[str] = None, team_id: Optional[str] = None,
                      metadata: Optional[dict] = None, drawer_id: Optional[str] = None, id: Optional[str] = None,
                      created_at: Optional[str] = None, access_count: int = 0, pinned: bool = False) -> dict:
        """Insert one record; raises DuplicateMemory when the same owner/wing/room/text exists."""
        rec_id = id or new_id()
        with self._lock:
            try:
                self._db.execute(
                    "INSERT INTO memories(id,drawer_id,content,memory_type,domain,agent_id,team_id,owner_id,metadata,wing,room,created_at,access_count,pinned)"
                    " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (rec_id, drawer_id, content, memory_type, domain, agent_id, team_id, owner_id,
                     json.dumps(metadata or {}), wing, room, created_at or now_iso(), access_count, int(pinned)))
            except sqlite3.IntegrityError:
                existing = self.find_identity(owner_id, wing, room, content)
                if existing is not None and existing["id"] != rec_id:
                    raise DuplicateMemory(existing) from None
                raise
        return self.get_memory(rec_id)

    def find_identity(self, owner_id: str, wing: str, room: str, content: str) -> Optional[dict]:
        return self._one("SELECT * FROM memories WHERE owner_id=? AND wing=? AND room=? AND content=?", (owner_id, wing, room, content))

    def get_memory(self, memory_id: str) -> Optional[dict]:
        return self._one("SELECT * FROM memories WHERE id=?", (memory_id,))

    def memories_by_ids(self, ids: list) -> dict:
        if not ids:
            return {}
        with self._lock:
            rows = self._db.execute(f"SELECT * FROM memories WHERE id IN ({','.join('?' * len(ids))})", ids).fetchall()
        return {r["id"]: self._memory(r) for r in rows}

    def update_memory(self, memory_id: str, **fields: Any) -> Optional[dict]:
        allowed = {"drawer_id", "content", "memory_type", "domain", "metadata", "wing", "room", "pinned"}
        bad = set(fields) - allowed
        if bad:
            raise ValueError(f"cannot update {sorted(bad)}")
        if not fields:
            return self.get_memory(memory_id)
        vals = {k: (json.dumps(v) if k == "metadata" else int(v) if k == "pinned" else v) for k, v in fields.items()}
        with self._lock:
            self._db.execute(f"UPDATE memories SET {','.join(f'{k}=?' for k in vals)} WHERE id=?", (*vals.values(), memory_id))
        return self.get_memory(memory_id)

    def delete_memory(self, memory_id: str) -> bool:
        with self._lock:
            return self._db.execute("DELETE FROM memories WHERE id=?", (memory_id,)).rowcount > 0

    def bump_access(self, ids: list) -> None:
        if ids:
            with self._lock:
                self._db.execute(f"UPDATE memories SET access_count=access_count+1 WHERE id IN ({','.join('?' * len(ids))})", ids)

    def count_memories(self) -> int:
        with self._lock:
            return self._db.execute("SELECT COUNT(*) FROM memories").fetchone()[0]

    def stats(self) -> dict:
        with self._lock:
            rows = self._db.execute("SELECT memory_type, domain, COUNT(*) AS n FROM memories GROUP BY memory_type, domain").fetchall()
        return {"total": sum(r["n"] for r in rows), "breakdown": [{"type": r["memory_type"], "domain": r["domain"], "count": r["n"]} for r in rows]}

    # ── audit ─────────────────────────────────────────────────────────────────
    def add_audit(self, memory_id: str, action: str, actor_id: str, *, previous_content: Optional[str] = None,
                  new_content: Optional[str] = None, changed_fields: Optional[dict] = None, actor_role: str = "user") -> None:
        with self._lock:
            self._db.execute(
                "INSERT INTO audit(id,memory_id,action,actor_id,actor_role,previous_content,new_content,changed_fields,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (new_id(), memory_id, action, actor_id or "anonymous", actor_role, previous_content, new_content, json.dumps(changed_fields or {}), now_iso()))

    def audit_for(self, memory_id: str) -> list:
        with self._lock:
            rows = self._db.execute("SELECT * FROM audit WHERE memory_id=? ORDER BY created_at DESC, rowid DESC", (memory_id,)).fetchall()
        return [{**dict(r), "changed_fields": json.loads(r["changed_fields"] or "{}")} for r in rows]

    # ── team scratchpad ───────────────────────────────────────────────────────
    def upsert_team(self, team_id: str, key: str, value: str, author_agent: Optional[str]) -> dict:
        with self._lock:
            self._db.execute(
                "INSERT INTO team_memory(id,team_id,key,value,author_agent,created_at) VALUES(?,?,?,?,?,?)"
                " ON CONFLICT(team_id,key) DO UPDATE SET value=excluded.value, author_agent=excluded.author_agent",
                (new_id(), team_id, key, value, author_agent, now_iso()))
            return dict(self._db.execute("SELECT * FROM team_memory WHERE team_id=? AND key=?", (team_id, key)).fetchone())

    def team_entries(self, team_id: str) -> list:
        with self._lock:
            return [dict(r) for r in self._db.execute("SELECT * FROM team_memory WHERE team_id=? ORDER BY created_at, rowid", (team_id,)).fetchall()]

    def clear_team(self, team_id: str) -> int:
        with self._lock:
            return self._db.execute("DELETE FROM team_memory WHERE team_id=?", (team_id,)).rowcount

    # ── extraction queue ──────────────────────────────────────────────────────
    def queue_extraction(self, conversation: str, owner_id: str, agent_id: Optional[str], team_id: Optional[str], source_device: Optional[str]) -> dict:
        row = {"id": new_id(), "created_at": now_iso()}
        with self._lock:
            self._db.execute("INSERT INTO pending_extractions(id,conversation,owner_id,agent_id,team_id,source_device,created_at) VALUES(?,?,?,?,?,?,?)",
                             (row["id"], conversation, owner_id, agent_id, team_id, source_device, row["created_at"]))
        return {"id": row["id"], "queued_at": row["created_at"]}

    def pending(self, limit: int = 200) -> list:
        with self._lock:
            return [dict(r) for r in self._db.execute(
                "SELECT * FROM pending_extractions WHERE processed_at IS NULL ORDER BY created_at, rowid LIMIT ?", (limit,)).fetchall()]

    def pending_search(self, owner_id: str, keywords: list, limit: int) -> list:
        sql, args = "SELECT conversation, created_at, source_device FROM pending_extractions WHERE owner_id=? AND processed_at IS NULL", [owner_id]
        if keywords:
            sql += " AND (" + " OR ".join("conversation LIKE ?" for _ in keywords) + ")"
            args += [f"%{k}%" for k in keywords]
        sql += " ORDER BY created_at DESC, rowid DESC LIMIT ?"
        with self._lock:
            return [dict(r) for r in self._db.execute(sql, (*args, limit)).fetchall()]

    def mark_processed(self, pending_id: str) -> None:
        with self._lock:
            self._db.execute("UPDATE pending_extractions SET processed_at=? WHERE id=?", (now_iso(), pending_id))

    def log_extraction(self, owner_id: str, agent_id: Optional[str], stored: int, conversation_length: int) -> None:
        with self._lock:
            self._db.execute("INSERT INTO extraction_log(id,owner_id,agent_id,memories_stored,conversation_length,created_at) VALUES(?,?,?,?,?,?)",
                             (new_id(), owner_id, agent_id, stored, conversation_length, now_iso()))

    # ── knowledge graph ───────────────────────────────────────────────────────
    def find_entity(self, owner_id: str, label: str) -> Optional[dict]:
        with self._lock:
            row = self._db.execute("SELECT * FROM entities WHERE owner_id=? AND lower(label)=lower(?)", (owner_id, label.strip())).fetchone()
        return dict(row) if row else None

    def insert_entity(self, owner_id: str, label: str, entity_type: str, *, memory_count: int = 1, id: Optional[str] = None,
                      created_at: Optional[str] = None) -> dict:
        ent_id, ts = id or new_id(), created_at or now_iso()
        with self._lock:
            self._db.execute("INSERT INTO entities(id,owner_id,label,entity_type,memory_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                             (ent_id, owner_id, label.strip(), entity_type, memory_count, ts, ts))
        return {"id": ent_id, "owner_id": owner_id, "label": label.strip(), "entity_type": entity_type, "memory_count": memory_count}

    def bump_entity(self, entity_id: str) -> None:
        with self._lock:
            self._db.execute("UPDATE entities SET memory_count=memory_count+1, updated_at=? WHERE id=?", (now_iso(), entity_id))

    def upsert_relation(self, owner_id: str, source_id: str, target_id: str, relation_type: str, *,
                        evidence_memory_id: Optional[str] = None, confidence: float = 1.0, evidence: Optional[list] = None) -> bool:
        """Insert a relation, or add evidence to the existing one. True when it is new."""
        with self._lock:
            row = self._db.execute("SELECT id, evidence FROM entity_relations WHERE source_id=? AND target_id=? AND relation_type=?",
                                   (source_id, target_id, relation_type)).fetchone()
            wanted = list(evidence or []) + ([evidence_memory_id] if evidence_memory_id else [])
            if row:
                ev = json.loads(row["evidence"] or "[]")
                merged = ev + [w for w in dict.fromkeys(wanted) if w not in ev]
                if merged != ev:
                    self._db.execute("UPDATE entity_relations SET evidence=? WHERE id=?", (json.dumps(merged), row["id"]))
                return False
            ev = list(dict.fromkeys(wanted))
            self._db.execute("INSERT INTO entity_relations(id,source_id,target_id,relation_type,confidence,evidence,owner_id) VALUES(?,?,?,?,?,?,?)",
                             (new_id(), source_id, target_id, relation_type, confidence, json.dumps(ev), owner_id))
            return True

    def entities(self, owner_id: Optional[str] = None, entity_type: Optional[str] = None, limit: int = 2000) -> list:
        sql, args = "SELECT * FROM entities WHERE 1=1", []
        if owner_id:
            sql += " AND owner_id=?"; args.append(owner_id)
        if entity_type:
            sql += " AND entity_type=?"; args.append(entity_type.lower())
        sql += " ORDER BY memory_count DESC, label LIMIT ?"
        with self._lock:
            return [dict(r) for r in self._db.execute(sql, (*args, limit)).fetchall()]

    def relations(self, owner_id: Optional[str] = None) -> list:
        sql, args = "SELECT * FROM entity_relations", []
        if owner_id:
            sql += " WHERE owner_id=?"; args.append(owner_id)
        with self._lock:
            return [{**dict(r), "evidence": json.loads(r["evidence"] or "[]")} for r in self._db.execute(sql, args).fetchall()]

    def unextracted(self, owner_id: str, limit: int) -> list:
        with self._lock:
            return [dict(r) for r in self._db.execute(
                "SELECT id, content, memory_type, domain FROM memories WHERE owner_id=? AND entity_extracted=0 ORDER BY created_at DESC LIMIT ?",
                (owner_id, limit)).fetchall()]

    def mark_extracted(self, ids: list) -> None:
        if ids:
            with self._lock:
                self._db.execute(f"UPDATE memories SET entity_extracted=1 WHERE id IN ({','.join('?' * len(ids))})", ids)

    def mark_extracted_before(self, owner_id: str, created_before: str) -> int:
        with self._lock:
            # a memory folded in from another owner was never seen by the graph being imported, whatever its date
            return self._db.execute("UPDATE memories SET entity_extracted=1 WHERE owner_id=? AND created_at<=? AND metadata NOT LIKE '%migrated_from_owner%'",
                                    (owner_id, created_before)).rowcount

    def reset_folded_extraction(self, owner_id: str) -> int:
        """Mark memories folded in from another owner as not yet covered by the graph."""
        with self._lock:
            return self._db.execute("UPDATE memories SET entity_extracted=0 WHERE owner_id=? AND metadata LIKE '%migrated_from_owner%'", (owner_id,)).rowcount
