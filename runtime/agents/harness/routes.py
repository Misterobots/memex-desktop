"""HTTP routes for external-harness consent and credentials (C14, H0 section 5a). Keys are write-only: they can be
saved or deleted, never read back."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from . import consent, policy

router = APIRouter(prefix="/api/v1/harness", tags=["harness"])


def _owner(request: Request) -> str:
    owner = (request.headers.get("x-authentik-username") or request.headers.get("x-authentik-uid") or "").strip()
    if not owner:
        raise HTTPException(status_code=401, detail="Could not resolve an authenticated owner")
    return owner


def _runtime(runtime: str) -> str:
    if runtime not in policy.EXTERNAL:
        raise HTTPException(status_code=404, detail=f"unknown harness {runtime!r}")
    return runtime


@router.get("")
def status(request: Request):
    owner = _owner(request)
    consent.init_table()
    return {"harnesses": consent.status(owner), "image": policy.HARNESS_IMAGE,
            "caps": {"max_turns": policy.DEFAULT_MAX_TURNS, "budget_usd": policy.DEFAULT_BUDGET_USD,
                     "wall_clock_min": policy.DEFAULT_WALL_CLOCK_S // 60}}


@router.put("/consent/{runtime}")
def give_consent(runtime: str, request: Request):
    owner = _owner(request)
    consent.init_table()
    consent.grant(owner, _runtime(runtime))
    return {"runtime": runtime, "consent": True}


@router.delete("/consent/{runtime}")
def revoke_consent(runtime: str, request: Request):
    owner = _owner(request)
    consent.init_table()
    consent.revoke(owner, _runtime(runtime))
    return {"runtime": runtime, "consent": False}


class KeyBody(BaseModel):
    api_key: str


@router.put("/credentials/{runtime}")
def save_credential(runtime: str, body: KeyBody, request: Request):
    owner = _owner(request)
    try:
        consent.save_credential(owner, _runtime(runtime), body.api_key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"runtime": runtime, "credential": True}


@router.delete("/credentials/{runtime}")
def delete_credential(runtime: str, request: Request):
    owner = _owner(request)
    consent.delete_credential(owner, _runtime(runtime))
    return {"runtime": runtime, "credential": False}
