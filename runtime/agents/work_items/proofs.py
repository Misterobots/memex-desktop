"""Proofs and judgments (plan F1 / settled decision S3).

A proof records that a check ran (test, QA, review, screenshot, diff) against a candidate. A judgment is the separate
act of accepting or rejecting it, by the user or a judge agent. There is no auto-accept: nothing here derives a
judgment from a proof's own verdict, and a proof's author can never judge it.
"""
from __future__ import annotations

import time
import uuid
from typing import Any

import work_items.store as _store
from work_items.models import WorkItemError

ARTIFACT_TYPES = ("test", "qa", "review", "screenshot", "diff")
PROOF_VERDICTS = ("pass", "fail", "inconclusive")
JUDGMENT_VERDICTS = ("accept", "reject")
JUDGED_BY = ("user", "judge_agent")

_PROOF_COLS = ("proof_id, owner_id, item_id, coordination_id, artifact_type, verdict, candidate_sha, "
               "evidence_path, created_by, created_at")
_JUDGMENT_COLS = "judgment_id, proof_id, owner_id, verdict, judged_by, judge_id, evidence, at"


def init_table() -> None:
    try:
        with _store._db() as conn:
            cur = conn.cursor()
            cur.execute("""
                CREATE TABLE IF NOT EXISTS proofs (
                    proof_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, item_id TEXT, coordination_id TEXT,
                    artifact_type TEXT NOT NULL, verdict TEXT NOT NULL, candidate_sha TEXT,
                    evidence_path TEXT, created_by TEXT NOT NULL, created_at BIGINT NOT NULL)""")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_proofs_owner ON proofs (owner_id, coordination_id)")
            cur.execute("""
                CREATE TABLE IF NOT EXISTS judgments (
                    judgment_id TEXT PRIMARY KEY, proof_id TEXT NOT NULL, owner_id TEXT NOT NULL,
                    verdict TEXT NOT NULL, judged_by TEXT NOT NULL, judge_id TEXT NOT NULL,
                    evidence TEXT, at BIGINT NOT NULL)""")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_judgments_proof ON judgments (proof_id)")
    except Exception as exc:
        raise WorkItemError(f"proofs init failed: {exc}") from exc


def _one(sql: str, params: tuple) -> dict | None:
    try:
        with _store._db() as conn:
            cur = conn.cursor()
            cur.execute(sql, params)
            r = cur.fetchone()
            return _store._row(cur, r) if r else None
    except Exception as exc:
        raise WorkItemError(f"proofs read failed: {exc}") from exc


def create_proof(owner_id: str, *, artifact_type: str, verdict: str, created_by: str, item_id: str | None = None,
                 coordination_id: str | None = None, candidate_sha: str | None = None,
                 evidence_path: str | None = None) -> str:
    if not owner_id or not (created_by or "").strip():
        raise WorkItemError("owner_id and created_by are required")
    if artifact_type not in ARTIFACT_TYPES:
        raise WorkItemError(f"artifact_type must be one of {ARTIFACT_TYPES}")
    if verdict not in PROOF_VERDICTS:
        raise WorkItemError(f"verdict must be one of {PROOF_VERDICTS}")
    if bool(item_id) == bool(coordination_id):
        raise WorkItemError("a proof belongs to exactly one of item_id or coordination_id")
    if item_id:
        item = _store.get_item(item_id, owner_id)
        if item is None:
            raise WorkItemError(f"unknown work item {item_id!r}")
        coordination_id = item["coordination_id"]
    proof_id = uuid.uuid4().hex
    try:
        with _store._db() as conn:
            conn.cursor().execute(
                f"INSERT INTO proofs ({_PROOF_COLS}) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (proof_id, owner_id, item_id, coordination_id, artifact_type, verdict, candidate_sha,
                 evidence_path, created_by, int(time.time())))
    except Exception as exc:
        raise WorkItemError(f"proof write failed: {exc}") from exc
    return proof_id


def get_proof(proof_id: str, owner_id: str) -> dict | None:
    return _one(f"SELECT {_PROOF_COLS} FROM proofs WHERE proof_id=%s AND owner_id=%s", (proof_id, owner_id))


def list_proofs(owner_id: str, *, item_id: str | None = None, coordination_id: str | None = None) -> list[dict]:
    if not owner_id or not (item_id or coordination_id):
        return []
    col, val = ("item_id", item_id) if item_id else ("coordination_id", coordination_id)
    try:
        with _store._db() as conn:
            cur = conn.cursor()
            cur.execute(f"SELECT {_PROOF_COLS} FROM proofs WHERE owner_id=%s AND {col}=%s ORDER BY created_at, proof_id",
                        (owner_id, val))
            return [_store._row(cur, r) for r in cur.fetchall()]
    except Exception as exc:
        raise WorkItemError(f"proofs read failed: {exc}") from exc


def judge(proof_id: str, owner_id: str, *, verdict: str, judged_by: str, judge_id: str,
          evidence: str | None = None) -> str:
    """Record accept/reject. ``judge_id`` is the user id or the judge agent's spec id; it must differ from the
    proof's ``created_by`` (the author can't judge their own proof). A proof is judged at most once."""
    if verdict not in JUDGMENT_VERDICTS:
        raise WorkItemError(f"verdict must be one of {JUDGMENT_VERDICTS}")
    if judged_by not in JUDGED_BY:
        raise WorkItemError(f"judged_by must be one of {JUDGED_BY}")
    if not (judge_id or "").strip():
        raise WorkItemError("judge_id is required")
    proof = get_proof(proof_id, owner_id)
    if proof is None:
        raise WorkItemError(f"a judgment requires an existing proof; unknown proof {proof_id!r}")
    if judge_id == proof["created_by"]:
        raise WorkItemError("the author of a proof cannot judge it")
    if judged_by == "judge_agent" and judge_id.lower().startswith("expert"):
        raise WorkItemError("expert actors cannot judge")
    if latest_judgment(proof_id, owner_id) is not None:
        raise WorkItemError("proof already judged")
    jid = uuid.uuid4().hex
    try:
        with _store._db() as conn:
            conn.cursor().execute(
                f"INSERT INTO judgments ({_JUDGMENT_COLS}) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                (jid, proof_id, owner_id, verdict, judged_by, judge_id, evidence, int(time.time())))
    except Exception as exc:
        raise WorkItemError(f"judgment write failed: {exc}") from exc
    return jid


def latest_judgment(proof_id: str, owner_id: str) -> dict | None:
    return _one(f"SELECT {_JUDGMENT_COLS} FROM judgments WHERE proof_id=%s AND owner_id=%s "
                "ORDER BY at DESC, judgment_id LIMIT 1", (proof_id, owner_id))


def acceptance_state(proof_id: str, owner_id: str) -> str:
    """'candidate' until judged, then 'accepted' or 'rejected'. Never derived from the proof's own verdict."""
    if get_proof(proof_id, owner_id) is None:
        raise WorkItemError(f"unknown proof {proof_id!r}")
    j = latest_judgment(proof_id, owner_id)
    return "candidate" if j is None else ("accepted" if j["verdict"] == "accept" else "rejected")
