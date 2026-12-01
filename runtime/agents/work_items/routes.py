"""HTTP routes for work items: Gauntlet handoffs (C3), run item lists (C4), proofs and judgments (F2, F3)."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from work_items import gauntlet, store
from work_items.models import WorkItemError

router = APIRouter(prefix="/api/v1/work-items", tags=["work-items"])


def _owner(request: Request) -> str:
    owner = (request.headers.get("x-authentik-username") or request.headers.get("x-authentik-uid") or "").strip()
    if not owner:
        raise HTTPException(status_code=401, detail="Could not resolve an authenticated owner")
    return owner


class ImportBody(BaseModel):
    packets: list[dict]


class SyncBody(BaseModel):
    packet: dict


@router.post("/gauntlet/import")
def import_gauntlet(body: ImportBody, request: Request):
    try:
        return gauntlet.import_handoffs(_owner(request), body.packets)
    except WorkItemError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/gauntlet/sync")
def sync_gauntlet(body: SyncBody, request: Request):
    try:
        return {"item_id": gauntlet.sync_handoff(_owner(request), body.packet)}
    except WorkItemError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/gauntlet/{handoff_id}")
def get_gauntlet_item(handoff_id: str, request: Request):
    owner = _owner(request)
    gauntlet.init_table()
    item_id = gauntlet.linked_item(owner, handoff_id)
    item = store.get_item(item_id, owner) if item_id else None
    if not item:
        raise HTTPException(status_code=404, detail="No work item for this handoff")
    return {"item": item, "transitions": store.transitions(item_id, owner)}


@router.get("/runs/{coordination_id}")
def list_run_items(coordination_id: str, request: Request):
    """Every work item of a run with its transitions, for the RunInspector and the Tasks board (plan C4)."""
    owner = _owner(request)
    try:
        store.init_table()
        items = store.list_items(coordination_id, owner)
        return {"run_id": coordination_id,
                "items": [{**i, "transitions": store.transitions(i["item_id"], owner)} for i in items]}
    except WorkItemError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


# -- Proofs and judgments (plans F2, F3) -----------------------------------------------------------------------

class JudgmentBody(BaseModel):
    verdict: str          # accept | reject
    evidence: str | None = None


@router.get("/runs/{coordination_id}/proofs")
def list_run_proofs(coordination_id: str, request: Request):
    """A run's proofs with their acceptance state (candidate / accepted / rejected) and judgment."""
    owner = _owner(request)
    from work_items import proofs
    try:
        proofs.init_table()
        rows = proofs.list_proofs(owner, coordination_id=coordination_id)
        return {"run_id": coordination_id, "proofs": [
            {**p, "acceptance": proofs.acceptance_state(p["proof_id"], owner),
             "judgment": proofs.latest_judgment(p["proof_id"], owner)} for p in rows]}
    except WorkItemError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/proofs/{proof_id}/judgment")
def judge_proof(proof_id: str, body: JudgmentBody, request: Request):
    """The user accepts or rejects a candidate. Rejected or already-judged proofs answer 409."""
    owner = _owner(request)
    from coordination.judgment import record_judgment
    from work_items import proofs
    if body.verdict not in ("accept", "reject"):
        raise HTTPException(status_code=400, detail="verdict must be accept or reject")
    proofs.init_table()
    if proofs.get_proof(proof_id, owner) is None:
        raise HTTPException(status_code=404, detail="Proof not found")
    try:
        return record_judgment(owner, proof_id, body.verdict, judged_by="user", judge_id=f"user:{owner}",
                               evidence=(body.evidence or "").strip()[:2000] or None)
    except WorkItemError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
