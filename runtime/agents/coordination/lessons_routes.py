"""HTTP routes for lesson curation in Agent Builder (plan D4): view, edit, pin, retire, delete, promote.

Lessons live in each member's MemPalace namespace (``agent/core:<role>``, plan D1/D2). Promotion copies a
lesson up one level, with a review step: ``dry_run`` returns the text before and after, and nothing is
written until the same request is sent with ``dry_run: false``.

- ``team``: appended to the team's ``culture`` (B11 culture layer), saved as a user overlay of the team.
- ``project``: appended to ``<project>/.memex/guidance.md`` (B11 project layer).
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from coordination import lessons

router = APIRouter(prefix="/api/v1/lessons", tags=["lessons"])


def _owner(request: Request) -> str:
    owner = (request.headers.get("x-authentik-username") or request.headers.get("x-authentik-uid") or "").strip()
    if not owner:
        raise HTTPException(status_code=401, detail="Could not resolve an authenticated owner")
    return owner


def _rows(role: str) -> list[dict]:
    try:
        return lessons.list_all(role)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Lessons are unavailable: the memory service didn't answer ({exc})")


def _find(role: str, key: str) -> tuple[dict, list[dict]]:
    rows = _rows(role)
    row = next((r for r in rows if r["key"] == key), None)
    if row is None:
        raise HTTPException(status_code=404, detail=f"no lesson {key!r} for {lessons.agent_ref(role)}")
    return row, rows


@router.get("/{role}")
def list_lessons(role: str, request: Request):
    """Every lesson of a member, newest first, retired ones included (marked)."""
    _owner(request)
    return {"agent_ref": lessons.agent_ref(role), "lessons": _rows(role)}


class PatchBody(BaseModel):
    lesson: Optional[str] = None
    situation: Optional[str] = None
    pinned: Optional[bool] = None
    retired: Optional[bool] = None


@router.patch("/{role}/{key}")
def edit_lesson(role: str, key: str, body: PatchBody, request: Request):
    _owner(request)
    _, rows = _find(role, key)
    patch = body.model_dump(exclude_none=True)
    if not patch:
        raise HTTPException(status_code=400, detail="nothing to change")
    try:
        return {"key": key, **lessons.update(role, key, patch, rows=rows)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))


@router.delete("/{role}/{key}")
def delete_lesson(role: str, key: str, request: Request):
    """Delete for good. Returns the lesson so the UI can offer undo (restore puts it back)."""
    _owner(request)
    row, _ = _find(role, key)
    from coordination.palace import _member_forget
    if not _member_forget(lessons.agent_ref(role), key):
        raise HTTPException(status_code=503, detail="the memory service didn't delete it")
    return {"deleted": row}


class RestoreBody(BaseModel):
    lesson: dict


@router.post("/{role}/restore")
def restore_lesson(role: str, body: RestoreBody, request: Request):
    """Undo a delete: store the lesson back under its own key."""
    _owner(request)
    data = dict(body.lesson)
    key = str(data.pop("key", "") or "")
    if not key.startswith("lesson:") or not str(data.get("lesson") or "").strip():
        raise HTTPException(status_code=400, detail="not a lesson")
    from coordination.palace import _member_store
    import json
    if not _member_store(lessons.agent_ref(role), key, json.dumps(data, ensure_ascii=False), author="memex-curation"):
        raise HTTPException(status_code=503, detail="the memory service didn't save it")
    return {"key": key, **data}


class PromoteBody(BaseModel):
    target: Literal["team", "project"]
    team_ref: Optional[str] = None
    project_root: Optional[str] = None
    dry_run: bool = True


def _project_root(given: str | None) -> Path:
    root = given or os.environ.get("MEMEX_PROJECT_ROOT") or ""
    if not root or not Path(root).is_dir():
        raise HTTPException(status_code=400, detail="No project is open, so there's no project guidance to promote to.")
    return Path(root).resolve()


def _team_overlay(team_ref: str, culture: str) -> tuple[dict, str]:
    """(overlay to save, current culture) for setting a team's culture."""
    from specs.routes import _registry
    reg = _registry()
    if team_ref not in reg.team_refs():
        raise HTTPException(status_code=404, detail=f"unknown team {team_ref!r}")
    current = reg.team(team_ref).team.culture or ""
    raw = reg._teams[team_ref]
    shadow = reg._shadow(reg._teams, team_ref) if raw.namespace not in ("user", "project") else None
    if raw.namespace == "user":
        data = dict(raw.data)
    elif shadow is not None and shadow.namespace == "user":
        data = dict(shadow.data)
    else:
        merged, _ = reg._merged(reg._teams, team_ref)
        data = {"spec": "team/1", "id": raw.data["id"], "version": merged.get("version", "1.0.0"),
                "name": merged.get("name", raw.data["id"]), "extends": team_ref, "base_version": merged.get("version")}
    data["culture"] = culture
    return data, current


@router.post("/{role}/{key}/promote")
def promote(role: str, key: str, body: PromoteBody, request: Request):
    _owner(request)
    row, rows = _find(role, key)
    if row.get("retired"):
        raise HTTPException(status_code=409, detail="a retired lesson can't be promoted; restore it first")
    if body.target == "team":
        if not body.team_ref:
            raise HTTPException(status_code=400, detail="pick a team")
        _, before = _team_overlay(body.team_ref, "")
        after = lessons.promoted_culture(before, row)
        where = f"{body.team_ref} culture"
        if not body.dry_run:
            from specs.routes import _registry, _write, check
            reg = _registry()
            data, _ = _team_overlay(body.team_ref, after)
            issues = check(reg, "teams", data)
            if issues:
                raise HTTPException(status_code=400, detail={"issues": issues})
            _write(reg, "teams", data)
    else:
        root = _project_root(body.project_root)
        path = root.joinpath(*lessons.PROJECT_GUIDANCE)
        before = path.read_text(encoding="utf-8") if path.is_file() else ""
        after = lessons.promoted_guidance(before, row)
        where = str(path)
        if not body.dry_run:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(f".{path.name}.tmp")
            tmp.write_text(after, encoding="utf-8", newline="\n")
            os.replace(tmp, path)
    result = {"target": body.target, "where": where, "before": before, "after": after,
              "changed": before != after, "dry_run": body.dry_run}
    if not body.dry_run:
        promoted = sorted(set(row.get("promoted_to") or []) | {where})
        try:
            lessons.update(role, key, {"promoted_to": promoted}, rows=rows)
        except Exception:
            pass  # the promotion itself is written; the marker is a convenience
    return result
