"""HTTP routes for watchdogs (plan J2): list (also read by ops_dashboard.py), create and switch off."""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from coordination import watchdogs

router = APIRouter(prefix="/api/v1/watchdogs", tags=["watchdogs"])


def _owner(request: Request) -> str:
    owner = (request.headers.get("x-authentik-username") or request.headers.get("x-authentik-uid") or "").strip()
    if not owner:
        raise HTTPException(status_code=401, detail="Could not resolve an authenticated owner")
    return owner


@router.get("")
def list_watchdogs(request: Request, run: Optional[str] = None, active: bool = False):
    owner = _owner(request)
    watchdogs.init_table()
    rows = watchdogs.list_watchdogs(owner, run, active_only=active)
    return {"watchdogs": [{**w, "firings": watchdogs.firings(w["watchdog_id"])[-5:]} for w in rows]}


class CreateBody(BaseModel):
    coordination_id: str
    trigger: str
    params: dict[str, Any]
    action: str
    message: str = ""


@router.post("")
def create_watchdog(body: CreateBody, request: Request):
    owner = _owner(request)
    watchdogs.init_table()
    try:
        wid = watchdogs.create(body.coordination_id, owner, body.trigger, body.params, body.action, body.message)
    except watchdogs.WatchdogError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"watchdog_id": wid}


@router.delete("/{watchdog_id}")
def switch_off(watchdog_id: str, request: Request):
    owner = _owner(request)
    if not watchdogs.deactivate(watchdog_id, owner):
        raise HTTPException(status_code=404, detail=f"no watchdog {watchdog_id!r}")
    return {"watchdog_id": watchdog_id, "active": False}
