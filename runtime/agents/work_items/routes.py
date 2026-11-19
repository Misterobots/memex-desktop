"""HTTP routes for the desktop's Gauntlet handoffs -> work items (plan C3)."""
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
