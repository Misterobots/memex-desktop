"""HTTP routes for Agent Builder (plan A4): list, validate, save and delete user spec overlays.

The runtime is the only writer of spec files, so the schema that loads a spec is the one that checks
it before it is saved: a spec that would not load is refused with every issue named, and nothing is
written. Edits are user overlays in ``MEMEX_DATA_DIR/specs/{agents,teams}/<id>.yaml`` (namespace
``user:``); module folders are never written (docs/specs/AGENT_TEAM_SPEC.md section 2).

Deploy (plan C2) binds an agent to one member slot of a team by saving a team overlay that edits
that team in place, with the member's ``agent_ref`` changed. Workers in that team's mode then use it
(``specs.runtime.worker_config``).
"""
from __future__ import annotations

import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any, Literal, Optional

import yaml
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

router = APIRouter(prefix="/api/v1/specs", tags=["specs"])

KINDS = {"agents": "agent/1", "teams": "team/1"}
SAFE_ID = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")


def _owner(request: Request) -> str:
    owner = (request.headers.get("x-authentik-username") or request.headers.get("x-authentik-uid") or "").strip()
    if not owner:
        raise HTTPException(status_code=401, detail="Could not resolve an authenticated owner")
    return owner


def _registry():
    from specs.runtime import get_registry
    reg = get_registry()
    if reg is None or reg.user_dir is None:
        raise HTTPException(status_code=503, detail="Specs are unavailable in this runtime")
    return reg


def _kind(kind: str) -> str:
    if kind not in KINDS:
        raise HTTPException(status_code=404, detail=f"unknown spec kind {kind!r}")
    return kind


def _summary(reg, kind: str, ref: str) -> dict:
    raw = (reg._agents if kind == "agents" else reg._teams)[ref]
    out: dict[str, Any] = {"ref": ref, "id": raw.data.get("id"), "name": raw.data.get("name") or raw.data.get("id"),
                           "namespace": raw.namespace, "editable": raw.namespace == "user",
                           "extends": raw.data.get("extends")}
    try:
        if kind == "agents":
            spec = reg.agent(ref)
            out.update(kind=spec.kind, role=spec.role, name=spec.name)
        else:
            team = reg.team(ref)
            out.update(name=team.team.name, members=len(team.members), loop=team.team.loop.kind)
            if team.flagged:
                out["flagged"] = team.flagged
        out["issues"] = []
    except Exception as exc:
        out["issues"] = list(getattr(exc, "issues", [str(exc)]))
    return out


@router.get("")
def list_specs(request: Request):
    """Every discoverable agent and team, with whether it loads and whether it is a user overlay."""
    _owner(request)
    reg = _registry()
    reg.refresh()
    return {"agents": [_summary(reg, "agents", r) for r in reg.agent_refs()],
            "teams": [_summary(reg, "teams", r) for r in reg.team_refs()],
            "load_errors": list(reg.load_errors)}


@router.get("/agents/{ref}")
def get_agent(ref: str, request: Request):
    _owner(request)
    reg = _registry()
    if ref not in reg.agent_refs():
        raise HTTPException(status_code=404, detail=f"unknown agent {ref!r}")
    raw = reg._agents[ref]
    try:
        resolved, issues = reg.agent(ref).model_dump(mode="json", exclude_none=True), []
    except Exception as exc:
        resolved, issues = None, list(getattr(exc, "issues", [str(exc)]))
    return {"ref": ref, "raw": raw.data, "editable": raw.namespace == "user", "resolved": resolved, "issues": issues}


def team_view(team) -> dict:
    """The resolved team as the builder draws it: members with their agent, edges, loop, culture."""
    t = team.team
    return {"ref": team.ref, "name": t.name, "deliverable": t.deliverable, "loop": t.loop.kind,
            "max_parallel": t.max_parallel, "culture": t.culture, "judge": t.judge, "flagged": team.flagged,
            "members": [{"id": m.id, "agent_ref": m.ref, "name": m.agent.name, "kind": m.agent.kind,
                         "role": m.agent.role, "count": m.count} for m in team.members],
            "edges": [{"from": e.from_, "to": e.to, "kind": e.kind} for e in t.edges]}


@router.get("/teams/{ref}")
def get_team(ref: str, request: Request):
    _owner(request)
    reg = _registry()
    if ref not in reg.team_refs():
        raise HTTPException(status_code=404, detail=f"unknown team {ref!r}")
    raw = reg._teams[ref]
    try:
        view, issues = team_view(reg.team(ref)), []
    except Exception as exc:
        view, issues = None, list(getattr(exc, "issues", [str(exc)]))
    return {"ref": ref, "raw": raw.data, "editable": raw.namespace == "user", "team": view, "issues": issues}


def check(reg, kind: str, data: dict) -> list[str]:
    """Issues for saving ``data`` as a user overlay, found by loading it beside the current specs."""
    spec_id = data.get("id") if isinstance(data, dict) else None
    if not isinstance(spec_id, str) or not SAFE_ID.match(spec_id):
        return ["id: must be 1-64 lowercase letters, digits, '_' or '-', starting with a letter"]
    if data.get("spec") != KINDS[kind]:
        return [f"spec: expected {KINDS[kind]!r}"]
    from .registry import SpecRegistry
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        if reg.user_dir.is_dir():
            shutil.copytree(reg.user_dir, root, dirs_exist_ok=True)
        (root / kind).mkdir(parents=True, exist_ok=True)
        (root / kind / f"{spec_id}.yaml").write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
        trial = SpecRegistry(reg.modules, user_dir=root, project_dir=reg.project_dir, context=reg.context)
        ref = f"user:{spec_id}"
        issues = [e for e in trial.load_errors if f"{kind}{os.sep}{spec_id}.yaml" in e or f"{kind}/{spec_id}.yaml" in e]
        if issues:
            return issues
        try:
            if kind == "agents":
                trial.agent(ref)
                # An overlay that edits a base in place changes that base for every team using it.
                if data.get("extends"):
                    trial.agent(data["extends"])
            else:
                trial.team(ref)
                if data.get("extends"):
                    trial.team(data["extends"])
        except Exception as exc:
            return list(getattr(exc, "issues", [str(exc)]))
    return []


class SaveBody(BaseModel):
    data: dict


class ValidateBody(BaseModel):
    kind: Optional[Literal["agents", "teams"]] = None
    data: Optional[dict] = None
    text: Optional[str] = None  # plan I2: YAML or JSON text, e.g. `memex specs validate <file>`


@router.post("/validate")
def validate(body: ValidateBody, request: Request):
    _owner(request)
    data = body.data
    if data is None:
        try:
            data = yaml.safe_load(body.text or "")
        except yaml.YAMLError as exc:
            return {"kind": body.kind, "issues": [f"not valid YAML: {exc}"]}
    if not isinstance(data, dict):
        return {"kind": body.kind, "issues": ["a spec must be a mapping"]}
    kind = body.kind or {"agent/1": "agents", "team/1": "teams"}.get(str(data.get("spec")))
    if kind is None:
        return {"kind": None, "issues": ["spec: expected 'agent/1' or 'team/1'"]}
    return {"kind": kind, "issues": check(_registry(), kind, data)}


def _write(reg, kind: str, data: dict) -> Path:
    path = reg.user_dir / kind / f"{data['id']}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(yaml.safe_dump(data, sort_keys=False, allow_unicode=True), encoding="utf-8", newline="\n")
    os.replace(tmp, path)
    reg.refresh()
    return path


@router.put("/{kind}/{spec_id}")
def save(kind: str, spec_id: str, body: SaveBody, request: Request):
    """Validate, then write the overlay. 400 with every issue when it would not load; nothing is written."""
    _owner(request)
    _kind(kind)
    reg = _registry()
    if body.data.get("id") != spec_id:
        raise HTTPException(status_code=400, detail={"issues": [f"id: the body's id must be {spec_id!r}"]})
    issues = check(reg, kind, body.data)
    if issues:
        raise HTTPException(status_code=400, detail={"issues": issues})
    _write(reg, kind, body.data)
    return {"ref": f"user:{spec_id}", "saved": True}


@router.delete("/{kind}/{spec_id}")
def delete(kind: str, spec_id: str, request: Request):
    """Remove a user overlay. Returns what was removed so the UI can offer undo (save it back)."""
    _owner(request)
    _kind(kind)
    reg = _registry()
    if not SAFE_ID.match(spec_id):
        raise HTTPException(status_code=400, detail={"issues": ["id: not a spec id"]})
    path = reg.user_dir / kind / f"{spec_id}.yaml"
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"no user {kind[:-1]} {spec_id!r}")
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    path.unlink()
    reg.refresh()
    return {"deleted": data}


class DeployBody(BaseModel):
    team_ref: str
    member_id: str
    agent_ref: str


def deploy_overlay(reg, team_ref: str, member_id: str, agent_ref: str) -> dict:
    """The team overlay that puts ``agent_ref`` in ``member_id``'s slot (members replace as a list)."""
    if team_ref not in reg.team_refs():
        raise HTTPException(status_code=404, detail=f"unknown team {team_ref!r}")
    if agent_ref not in reg.agent_refs():
        raise HTTPException(status_code=404, detail=f"unknown agent {agent_ref!r}")
    raw = reg._teams[team_ref]
    shadow = reg._shadow(reg._teams, team_ref) if raw.namespace not in ("user", "project") else None
    if raw.namespace == "user":
        base = dict(raw.data)
    elif shadow is not None and shadow.namespace == "user":
        base = dict(shadow.data)
    else:
        merged, namespace = reg._merged(reg._teams, team_ref)
        # Bare refs mean the base's own module; qualify them so they keep meaning that in user storage.
        members = [{**m, "agent_ref": reg.qualify(m["agent_ref"], namespace)} for m in merged.get("members", [])]
        base = {"spec": "team/1", "id": raw.data["id"], "version": merged.get("version", "1.0.0"),
                "name": merged.get("name", raw.data["id"]), "extends": team_ref,
                "base_version": merged.get("version"), "members": members}
    members = [dict(m) for m in base.get("members") or []]
    if not any(m.get("id") == member_id for m in members):
        raise HTTPException(status_code=400, detail={"issues": [f"{team_ref} has no member {member_id!r}"]})
    for m in members:
        if m.get("id") == member_id:
            m["agent_ref"] = agent_ref
    base["members"] = members
    return base


@router.post("/deploy")
def deploy(body: DeployBody, request: Request):
    _owner(request)
    reg = _registry()
    data = deploy_overlay(reg, body.team_ref, body.member_id, body.agent_ref)
    issues = check(reg, "teams", data)
    if issues:
        raise HTTPException(status_code=400, detail={"issues": issues})
    _write(reg, "teams", data)
    return {"ref": f"user:{data['id']}", "team_ref": body.team_ref, "member_id": body.member_id,
            "agent_ref": body.agent_ref}


# -- bundles (plan A5) -------------------------------------------------------------------------------------------

def _skills_root(reg, team_id: str):
    return reg.user_dir.parent / "bundle-skills" / team_id


@router.get("/teams/{ref}/bundle")
def export_bundle(ref: str, request: Request):
    """The team as a .memexteam bundle, base64-encoded."""
    import base64
    from .bundle import BundleError, export
    _owner(request)
    reg = _registry()
    if ref not in reg.team_refs():
        raise HTTPException(status_code=404, detail=f"unknown team {ref!r}")
    try:
        data = export(reg, ref)
    except BundleError as exc:
        raise HTTPException(status_code=400, detail={"issues": exc.issues})
    return {"filename": f"{ref.split(':', 1)[1]}.memexteam", "data_b64": base64.b64encode(data).decode()}


class BundleBody(BaseModel):
    data_b64: str
    approved_skills: list[str] = []


def _bundle_bytes(body: BundleBody) -> bytes:
    import base64
    import binascii
    try:
        return base64.b64decode(body.data_b64, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=400, detail={"issues": ["the bundle is not valid base64"]})


@router.post("/bundles/preview")
def preview_bundle(body: BundleBody, request: Request):
    """Check a bundle and say what installing it would do. Writes nothing."""
    from .bundle import BundleError, preview
    _owner(request)
    reg = _registry()
    try:
        plan = preview(reg, _bundle_bytes(body))
    except BundleError as exc:
        raise HTTPException(status_code=400, detail={"issues": exc.issues})
    return {**plan, "skills_root": str(_skills_root(reg, plan["team_id"]))}


@router.post("/bundles/install")
def install_bundle(body: BundleBody, request: Request):
    """Install a checked bundle. 409 until every bundled skill is approved (by hash); nothing is written before."""
    from .bundle import BundleError, install, preview
    _owner(request)
    reg = _registry()
    data = _bundle_bytes(body)
    try:
        plan = preview(reg, data)
        if plan["issues"]:
            raise HTTPException(status_code=400, detail={"issues": plan["issues"]})
        pending = [s for s in plan["skills"] if s["sha256"] not in set(body.approved_skills)]
        if pending:
            raise HTTPException(status_code=409, detail={"issues": [f"skill {s['name']} needs your approval" for s in pending],
                                                         "skills": pending})
        return install(reg, data, body.approved_skills, _skills_root(reg, plan["team_id"]))
    except BundleError as exc:
        raise HTTPException(status_code=400, detail={"issues": exc.issues})

