"""HTTP routes for consulting an expert outside a run (plan I3: `memex_consult_expert` over the MCP bridge).

The consult follows the G2 protocol (clarifying questions capped at 2, the six-field answer, the consult cap) and
the G3 knowledge context. Outside a run there is no coordination session, so each owner gets one standing session
for the life of the runtime: its consult cap and the experts' warm history last until the runtime restarts.

The expert answers in one structured model call with no tools: it can't read files here, which keeps an outside
caller from using an expert as a way into the workspace. Its knowledge sources still reach it (G3).
"""
from __future__ import annotations

import asyncio
import json
import threading
from types import SimpleNamespace
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from coordination import experts

router = APIRouter(prefix="/api/v1/experts", tags=["experts"])

_sessions: dict[str, SimpleNamespace] = {}
_lock = threading.Lock()

_SCHEMA = {
    "type": "object",
    "properties": {
        "clarify": {"type": "string", "description": "One question for the caller, only if you can't answer without it"},
        "assessment": {"type": "string"}, "guidance": {"type": "string"}, "references": {"type": "string"},
        "risks": {"type": "string"}, "confidence": {"type": "string", "enum": ["low", "medium", "high"]},
        "outside_my_domain": {"type": "string"},
    },
}
_KEYS = ("assessment", "guidance", "references", "risks", "confidence", "outside_my_domain")


def _owner(request: Request) -> str:
    owner = (request.headers.get("x-authentik-username") or request.headers.get("x-authentik-uid") or "").strip()
    if not owner:
        raise HTTPException(status_code=401, detail="Could not resolve an authenticated owner")
    return owner


def session_for(owner: str) -> SimpleNamespace:
    with _lock:
        if owner not in _sessions:
            _sessions[owner] = SimpleNamespace(run_mode="", coordination_id=f"standalone:{owner}")
        return _sessions[owner]


def _structured(system: str, instruction: str) -> dict:
    from coordination.frameworks import structured_llm_call
    return structured_llm_call(instruction, _SCHEMA, system=system, temperature=0.3, num_predict=900, timeout=120) or {}


async def run_expert(ref, spec, system, past, message, *, llm=None) -> str:
    """One expert turn as text the G2 parser reads: `CLARIFY: ...` or the six fields."""
    transcript = "\n\n".join(f"{'Caller' if r == 'user' else 'You'}: {t}" for r, t in past)
    instruction = (f"Earlier in this consult:\n{transcript}\n\n" if transcript else "") + f"Caller: {message}"
    out = await asyncio.to_thread(llm or _structured, system, instruction)
    if str(out.get("clarify") or "").strip() and not str(out.get("assessment") or "").strip():
        return f"CLARIFY: {out['clarify'].strip()}"
    return "\n".join(f"{field}: {out.get(key, '')}" for field, key in zip(experts.FIELDS, _KEYS))


@router.get("")
def list_experts(request: Request):
    _owner(request)
    return {"experts": [{"ref": ref, "name": spec.name, "domain": spec.expert.domain, "charter": spec.expert.charter}
                        for ref, spec in experts.available()]}


class ConsultBody(BaseModel):
    expert: Optional[str] = None
    question: Optional[str] = None
    context_refs: list[str] = []
    consult_id: Optional[str] = None
    answer: Optional[str] = None


@router.post("/consult")
async def consult(body: ConsultBody, request: Request):
    """Returns {result, consult_id, status}: the G2 tool text, and where the consult stands."""
    owner = _owner(request)
    session = session_for(owner)
    text = await experts.consult(session, f"cli:{owner}", body.model_dump(exclude_none=True), run_expert)
    m = experts.CONSULT_ID.search(text)
    consult = experts.ledger_for(session).consults.get(m.group(0)) if m else None
    return {"result": text, "consult_id": consult.consult_id if consult else None,
            "status": consult.status if consult else "refused",
            "block": consult.block if consult and consult.block else None}
