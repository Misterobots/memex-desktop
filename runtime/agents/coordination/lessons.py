"""Lesson capture (plan D2). Recall lives in specs/runtime.py (B11), reading the same member memory.

A lesson is written to the member's MemPalace namespace (``agent/core:<role>``, plan D1) at these triggers:

  run_end            the run's outcome, written for the coordinator
  stuck              the MarsRL stuck lever fired: its reason and the corrective tweak
  verifier_fail      a verifier or critic FAIL, with its reason, written for each role whose work it judged
  user_correction    the user steered a running Code session
  objection_resolved the user answered a worker's objection (wired by the caller that receives the answer)
  consult_outcome    plan G3: for each expert consulted in a run, whether the run that used its advice passed

Shape, stored as JSON in the memory value::

  {trigger, situation, lesson, evidence_ref, confidence, created}

Before storing, the namespace is searched with the lesson text (MemPalace ranks by embedding similarity).
When the closest stored lesson is a near duplicate (service score >= DUP_SCORE when it reports one,
otherwise text similarity >= DUP_TEXT), nothing is written. Capture never raises: a lesson that cannot
be saved is logged and the run carries on.
"""
from __future__ import annotations

import difflib
import hashlib
import json
import logging
import re
import time
from typing import Any

logger = logging.getLogger("agents.coordination.lessons")

TRIGGERS = ("run_end", "stuck", "verifier_fail", "user_correction", "objection_resolved", "consult_outcome")
DUP_SCORE = 0.92
DUP_TEXT = 0.85
_MAX = {"situation": 400, "lesson": 600, "evidence_ref": 300}


def agent_ref(role: str) -> str:
    role = (role or "coder").strip().lower()
    return role if ":" in role else f"core:{role}"


def make(trigger: str, situation: str, lesson: str, *, evidence_ref: str = "", confidence: float = 0.6) -> dict:
    if trigger not in TRIGGERS:
        raise ValueError(f"unknown lesson trigger {trigger!r}")
    lesson = " ".join((lesson or "").split())
    if not lesson:
        raise ValueError("a lesson needs text")
    return {
        "trigger": trigger,
        "situation": " ".join((situation or "").split())[:_MAX["situation"]],
        "lesson": lesson[:_MAX["lesson"]],
        "evidence_ref": (evidence_ref or "")[:_MAX["evidence_ref"]],
        "confidence": round(max(0.0, min(1.0, float(confidence))), 2),
        "created": int(time.time()),
    }


def _lesson_text(value: Any) -> str:
    """The lesson sentence from a stored value (JSON lesson, or a plain-text memory)."""
    if isinstance(value, dict):
        return str(value.get("lesson") or "")
    try:
        parsed = json.loads(value)
        if isinstance(parsed, dict) and parsed.get("lesson"):
            return str(parsed["lesson"])
    except (TypeError, ValueError):
        pass
    return str(value or "")


def format_for_prompt(value: Any) -> str:
    """How a recalled lesson reads in a worker prompt: the lesson, then where it came from."""
    try:
        parsed = value if isinstance(value, dict) else json.loads(value)
    except (TypeError, ValueError):
        return str(value)
    if not isinstance(parsed, dict) or not parsed.get("lesson"):
        return str(value)
    when = f" (from {parsed['trigger'].replace('_', ' ')}" + (f": {parsed['situation'][:120]}" if parsed.get("situation") else "") + ")"
    return parsed["lesson"] + when


def _search(ref: str, text: str) -> list[dict]:
    from coordination import palace
    import requests
    resp = requests.post(f"{palace._MEMPALACE_URL}/v1/team/{palace._member_scope_id(ref)}/search",
                         json={"query": text, "limit": 3}, headers=palace.memory_headers(),
                         timeout=palace._MEMPALACE_TIMEOUT)
    if resp.status_code != 200:
        raise RuntimeError(f"lesson search HTTP {resp.status_code}")
    return [r for r in (resp.json() or []) if isinstance(r, dict)]


def is_duplicate(lesson: str, rows: list[dict]) -> bool:
    for row in rows:
        score = row.get("score", row.get("similarity"))
        if isinstance(score, (int, float)) and score >= DUP_SCORE:
            return True
        other = _lesson_text(row.get("value"))
        if other and difflib.SequenceMatcher(None, lesson.lower(), other.lower()).ratio() >= DUP_TEXT:
            return True
    return False


def record(role: str, lesson: dict, *, search=None, store=None) -> str:
    """Store one lesson for ``role``. Returns "stored", "duplicate" or "failed". Never raises."""
    ref = agent_ref(role)
    try:
        rows = (search or _search)(ref, lesson["lesson"])
    except Exception as exc:  # dedup unavailable: still store, a duplicate is cheaper than a lost lesson
        logger.info("[Lessons] dedup search failed for %s: %s", ref, exc)
        rows = []
    if is_duplicate(lesson["lesson"], rows):
        logger.info("[Lessons] duplicate %s lesson for %s skipped", lesson["trigger"], ref)
        return "duplicate"
    digest = hashlib.sha256(lesson["lesson"].lower().encode()).hexdigest()[:12]
    key = f"lesson:{lesson['trigger']}:{digest}"
    try:
        if store is None:
            from coordination.palace import _member_store
            store = _member_store
        ok = store(ref, key, json.dumps(lesson, ensure_ascii=False), author="memex-lessons")
    except Exception as exc:
        logger.warning("[Lessons] store failed for %s: %s", ref, exc)
        ok = False
    if not ok:
        logger.warning("[Lessons] %s lesson for %s was not saved", lesson["trigger"], ref)
        return "failed"
    return "stored"


# -- triggers --------------------------------------------------------------------------------------------------

_FAIL_LINE = re.compile(r"(?i)\b(FAIL|INCONCLUSIVE)\b")


def verifier_fail_reason(verify_text: str, limit: int = 500) -> str:
    """The verifier's own words for what failed: the lines naming a FAIL, else the text before the verdict."""
    lines = [l.strip(" -*\t") for l in (verify_text or "").splitlines()
             if _FAIL_LINE.search(l) and not l.strip().upper().startswith("VERDICT")]
    text = " ".join(lines) if lines else (verify_text or "").rsplit("VERDICT", 1)[0]
    return " ".join(text.split())[:limit]


def on_run_end(goal: str, status: str, error: str | None, run_id: str, **kw) -> str:
    outcome = f"ended {status}" + (f": {error}" if error else "")
    lesson = (f"A run with this goal {outcome}. Check this before repeating the same approach."
              if status != "completed" else f"A run with this goal completed and passed verification.")
    return record("coordinator", make("run_end", goal, lesson, evidence_ref=f"run:{run_id}",
                                      confidence=0.5 if status == "completed" else 0.6), **kw)


def on_stuck(role: str, task: str, report: dict, run_id: str = "", **kw) -> str:
    reason, tweak = str(report.get("reason") or "no progress"), str(report.get("tweak") or "")
    lesson = f"Got stuck: {reason}." + (f" What to try instead: {tweak}" if tweak else "")
    return record(role, make("stuck", task, lesson, evidence_ref=f"run:{run_id}" if run_id else "", confidence=0.6), **kw)


def on_verifier_fail(roles: list[str], goal: str, verify_text: str, run_id: str, **kw) -> dict[str, str]:
    reason = verifier_fail_reason(verify_text)
    lesson = make("verifier_fail", goal, f"An independent verifier failed this work: {reason}",
                  evidence_ref=f"run:{run_id}#verification", confidence=0.8)
    return {r: record(r, lesson, **kw) for r in dict.fromkeys(agent_ref(r) for r in roles if r)}


def on_user_correction(role: str, message: str, session_id: str, **kw) -> str:
    lesson = f"The user corrected the work mid-run: \"{message.strip()}\". Apply this without being told again."
    return record(role, make("user_correction", "", lesson, evidence_ref=f"session:{session_id}", confidence=0.9), **kw)


def on_objection_resolved(role: str, objection: str, resolution: str, run_id: str, **kw) -> str:
    lesson = f"An objection (\"{objection.strip()}\") was resolved: {resolution.strip()}"
    return record(role, make("objection_resolved", objection, lesson, evidence_ref=f"run:{run_id}", confidence=0.85), **kw)


def on_consult_outcome(expert_ref: str, question: str, guidance: str, outcome: str, run_id: str, **kw) -> str:
    """Plan G3: tell an expert whether advice it gave held up. Written to the expert's own namespace."""
    held = outcome == "PASS"
    lesson = (f"Advice that held up (the run passed verification): {guidance.strip()[:300]}" if held else
              f"Advice given here was followed by a run that {'failed verification' if outcome == 'FAIL' else 'ended without a pass'}; "
              f"reconsider it: {guidance.strip()[:300]}")
    return record(expert_ref, make("consult_outcome", question, lesson, evidence_ref=f"run:{run_id}",
                                   confidence=0.7 if held else 0.6), **kw)


# -- curation (plan D4) ----------------------------------------------------------------------------------------
# A stored lesson may carry ``pinned`` (always recalled, first), ``retired`` (never recalled, kept so it can be
# restored) and ``promoted_to`` (where its text was copied: team culture or project guidance).

PROMOTE_TARGETS = ("team", "project")
PROJECT_GUIDANCE = (".memex", "guidance.md")


def parse(value: Any) -> dict:
    """A stored value as a lesson dict; a plain-text memory becomes {lesson: text}."""
    if isinstance(value, dict):
        return dict(value)
    try:
        parsed = json.loads(value)
        if isinstance(parsed, dict):
            return parsed
    except (TypeError, ValueError):
        pass
    return {"lesson": str(value or ""), "trigger": "manual"}


def list_all(role: str) -> list[dict]:
    """Every lesson of a member, newest first, as [{key, ...lesson}]. Raises when MemPalace fails."""
    from coordination import palace
    import requests
    ref = agent_ref(role)
    resp = requests.get(f"{palace._MEMPALACE_URL}/v1/team/{palace._member_scope_id(ref)}",
                        headers=palace.memory_headers(), timeout=palace._MEMPALACE_TIMEOUT)
    if resp.status_code != 200:
        raise RuntimeError(f"lessons list HTTP {resp.status_code}")
    rows = [r for r in (resp.json() or []) if isinstance(r, dict) and r.get("key")]
    return [{"key": str(r["key"]), **parse(r.get("value"))} for r in reversed(rows)]


def curate(recalled: dict[str, str], all_rows: list[dict] | None = None) -> dict[str, str]:
    """What a worker sees: retired lessons dropped, pinned lessons first (even when the search missed them)."""
    out: dict[str, str] = {}
    for row in all_rows or []:
        if row.get("pinned") and not row.get("retired"):
            out[row["key"]] = json.dumps({k: v for k, v in row.items() if k != "key"}, ensure_ascii=False)
    for key, value in recalled.items():
        if key not in out and not parse(value).get("retired"):
            out[key] = value
    return out


def update(role: str, key: str, patch: dict, *, rows: list[dict] | None = None, store=None) -> dict:
    """Edit a stored lesson (text, situation, pinned, retired, promoted_to). Returns the new lesson."""
    current = next((r for r in (rows if rows is not None else list_all(role)) if r["key"] == key), None)
    if current is None:
        raise KeyError(key)
    allowed = {"lesson", "situation", "pinned", "retired", "promoted_to"}
    bad = set(patch) - allowed
    if bad:
        raise ValueError(f"can't change {sorted(bad)}")
    new = {k: v for k, v in current.items() if k != "key"}
    for k, v in patch.items():
        if k in ("lesson", "situation"):
            v = " ".join(str(v or "").split())[:_MAX[k]]
            if k == "lesson" and not v:
                raise ValueError("a lesson needs text")
        if k in ("pinned", "retired"):
            v = bool(v)
        new[k] = v
    new["edited"] = int(time.time())
    if store is None:
        from coordination.palace import _member_store
        store = _member_store
    if not store(agent_ref(role), key, json.dumps(new, ensure_ascii=False), author="memex-curation"):
        raise RuntimeError("lesson was not saved")
    return new


def promotion_text(lesson: dict) -> str:
    return "- " + " ".join(str(lesson.get("lesson") or "").split())


def promoted_culture(current: str, lesson: dict) -> str:
    line = promotion_text(lesson)
    current = (current or "").rstrip()
    return current if line in current.splitlines() else (f"{current}\n{line}" if current else line)


def promoted_guidance(current: str, lesson: dict) -> str:
    line = promotion_text(lesson)
    current = current or ""
    if line in current.splitlines():
        return current
    head = "" if current.strip() else "# Project guidance\n\nPromoted from agent lessons in Memex. Edit freely.\n\n"
    sep = "" if not current or current.endswith("\n") else "\n"
    return f"{head}{current}{sep}{line}\n"
