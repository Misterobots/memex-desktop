"""Objection channel and verifier veto (plan B8).

Pure functions, no heavy imports, so they are tested where orchestrator.py cannot be imported.

**Objection.** A worker may add ``OBJECTION: <what is wrong with the assignment and why>`` to its return
block when it believes the plan itself is wrong (wrong goal, unsafe step, a requirement that cannot be
met). The coordinator must either adjust the plan or escalate to the user, and say which. Today the
coordinator always escalates: it has no automatic replanner yet, and silently continuing is exactly
what the objection channel exists to stop.

**Veto.** A verifier or critic ``VERDICT: FAIL`` decides the run's outcome. Synthesis confidence is the
coordinator's opinion of its own plan; it never overrides an independent FAIL.
"""
from __future__ import annotations

import re

_OBJECTION = re.compile(r"^[\s>*\-]*\**\s*OBJECTION\s*\**\s*:\s*\**\s*(.*)$", re.I)
_FIELD = re.compile(r"^[\s>*\-]*\**\s*(CHANGED|EVIDENCE|NOT CHECKED|UNCERTAINTY|NEXT|VERDICT)\s*\**\s*:", re.I)
_VERDICT = re.compile(r"(?im)^[ \t>*]*\**VERDICT:\**[ \t]*(PASS|FAIL|INCONCLUSIVE)\b")
_NONE = {"", "none", "n/a", "-", "no", "no objection", "none."}

ESCALATE = "escalate"
REPLAN = "replan"


def parse_objection(text: str | None) -> str | None:
    """The worker's objection, or None. The last OBJECTION line wins; it may continue on following lines."""
    found: str | None = None
    current: list[str] | None = None
    for line in (text or "").splitlines():
        m = _OBJECTION.match(line)
        if m:
            current = [m.group(1).strip()]
            found = None
            continue
        if current is not None:
            if not line.strip() or _FIELD.match(line):
                found, current = " ".join(p for p in current if p).strip(), None
            else:
                current.append(line.strip())
    if current is not None:
        found = " ".join(p for p in current if p).strip()
    return None if found is None or found.lower() in _NONE else found


def decide_objection(objection: str, *, can_replan: bool = False) -> tuple[str, str]:
    """(action, narration) for an objection. Escalates unless a replanner is available."""
    if can_replan:
        return REPLAN, f"A worker objected to its assignment: {objection}. I'm adjusting the plan before continuing."
    return ESCALATE, (f"A worker objected to its assignment: {objection}. I can't safely adjust the plan "
                      "on my own, so I'm stopping that step and asking you how to proceed.")


def verifier_verdict(text: str | None) -> str | None:
    """The verifier's final standalone VERDICT (PASS, FAIL or INCONCLUSIVE), or None when it gave none."""
    verdicts = _VERDICT.findall(text or "")
    return verdicts[-1].upper() if verdicts else None


def run_outcome(verify_text: str | None, synthesis_confidence: float | None = None,
                objections: int = 0) -> tuple[str, str | None]:
    """(status, error) for the end of a run.

    A FAIL fails the run whatever the confidence was. Otherwise an escalated objection leaves the run
    waiting for the user (``needs_input``) instead of reporting it complete.
    """
    if verifier_verdict(verify_text) == "FAIL":
        conf = f" (synthesis confidence {synthesis_confidence:.0%} does not override it)" if synthesis_confidence else ""
        return "failed", f"Verifier returned VERDICT: FAIL{conf}"
    if objections:
        return "needs_input", f"{objections} worker objection(s) need your decision"
    return "completed", None
