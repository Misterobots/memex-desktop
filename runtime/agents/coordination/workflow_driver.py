"""Run a team's ``workflow:`` from the orchestrator (plan J1, second half).

``workflow.py`` is the state machine; this module drives it during a run. A team runs as a workflow when its
``loop.kind`` is ``workflow`` (a user's edit of a mode's team, or a team passed to the run explicitly). Each step:

1. the step's work item is claimed by a fresh worker for the step's member,
2. that member's agent does the step and ends its reply with ``OUTCOME: pass|fail|handoff|blocked``,
3. the item is closed (``done``, or ``escalated`` when blocked) and the workflow advances to the next step.

A reply without an ``OUTCOME:`` line counts as ``pass`` when the worker finished and ``fail`` when it didn't.
The run ends on a terminal: ``done`` -> completed, ``failed`` -> failed, ``needs_user`` -> needs_input.
``MAX_STEPS`` bounds a run even if a workflow's ``max_visits`` are generous.
"""
from __future__ import annotations

import logging
import re
from typing import Callable, Generator, Optional

from .workflow import OUTCOMES, WorkflowRun, step_of

logger = logging.getLogger(__name__)

MAX_STEPS = 24
_OUTCOME_RE = re.compile(r"^\s*\**OUTCOME\**\s*:\s*\**\s*(pass|fail|handoff|blocked)\b", re.I | re.M)
RUN_STATUS = {"done": "completed", "failed": "failed", "needs_user": "needs_input"}


def parse_outcome(text: str | None, finished: bool) -> str:
    """The step's outcome: the last ``OUTCOME:`` line in the reply, else pass/fail from how the worker ended."""
    found = _OUTCOME_RE.findall(text or "")
    if found:
        return found[-1].lower()
    return "pass" if finished and (text or "").strip() else "fail"


def result_block(reply: str | None, step_id: str, outcome: str) -> dict:
    """The worker's own return block when it wrote one; the missing fields say they weren't reported."""
    try:
        from prompts.role_contracts import parse_return_block
        rb = parse_return_block(reply or "") or {}
    except Exception:
        rb = {}
    fallback = {"CHANGED": f"step {step_id} ended with outcome {outcome}",
                "EVIDENCE": f"the worker's reply to step {step_id} (no return block)",
                "NOT CHECKED": "not reported by the worker", "UNCERTAINTY": "not reported by the worker",
                "NEXT": "the workflow's next step"}
    return {k: (rb.get(k) or "").strip() or v for k, v in fallback.items()}


def workflow_team(mode: str | None, team_ref: str | None = None, reg=None):
    """The ResolvedTeam to run as a workflow, or None to use the normal pipeline.

    An explicit ``team_ref`` wins; otherwise the run mode's team (with any user/project edit of it).
    """
    try:
        from specs.runtime import get_registry, team_for_mode
        reg = reg if reg is not None else get_registry()
        ref = team_ref or team_for_mode(mode or "")
        if reg is None or not ref or ref not in reg.team_refs():
            return None
        team = reg.team(ref)
    except Exception as exc:
        logger.warning("[workflow] team for mode %r unavailable: %s", mode, exc)
        return None
    if team.team.loop.kind != "workflow" or team.team.workflow is None:
        return None
    return team


def step_prompt(task: str, step, member_role: str, history: list[dict], extra: str = "") -> str:
    lines = [f"[Workflow step: {step.id}] You are the team's {member_role}.",
             f"Task:\n{task}"]
    if history:
        lines.append("Earlier steps in this run:")
        for h in history[-4:]:
            lines.append(f"- {h['step']} -> {h['outcome']}:\n{(h['result'] or '').strip()[:2000]}")
    if extra:
        lines.append(extra)
    allowed = sorted(step.on) if step.on else list(OUTCOMES)
    lines.append("When you finish, end your reply with one line: OUTCOME: <" + "|".join(allowed) + ">. "
                 "Use blocked only when you need a decision from the user.")
    return "\n\n".join(lines)


def run_team_workflow(team, *, coordination_id: str, owner_id: str, task: str, context: dict | None,
                      run_step: Callable[[object, str, str], Generator[dict, None, tuple[str, bool]]],
                      store=None, extra_prompt: str = "") -> Generator[dict, None, dict]:
    """Drive ``team``'s workflow to a terminal. Yields stream events; returns {status, terminal, trace, reason}.

    ``run_step(member, worker_role, prompt, claim=...)`` runs one step and returns (reply, finished). It registers
    the worker and calls ``claim(worker_id)`` before starting, so the step's item is claimed by that worker.
    """
    wf = team.team.workflow
    members = {m.id: m for m in team.members}
    run = WorkflowRun(wf, coordination_id, str(owner_id or "anonymous"),
                      {mid: m.agent.role for mid, m in members.items()}, task=task, context=context, store=store)
    st = run.store
    resumed = run.resume()
    item_id = resumed["item_id"] if resumed else run.start()
    if resumed:
        yield {"type": "log", "content": f"[Workflow] Resuming at step {resumed['step']}."}
    history: list[dict] = []
    for _ in range(MAX_STEPS):
        item = next(i for i in run._items() if i["item_id"] == item_id)
        step = wf.step(step_of(item)[0])
        member = members[step.member]
        role = member.agent.role
        yield {"type": "status", "content": f"Workflow step {step.id} ({member.id})"}
        prompt = step_prompt(task, step, role, history, extra_prompt)

        claimed: dict = {}

        def claim(worker_id: str, _item=item_id) -> None:
            if st.claim(_item, worker_id):
                claimed["by"] = worker_id

        reply, finished = yield from run_step(member, role, prompt, claim=claim)
        outcome = parse_outcome(reply, finished)
        if "by" in claimed:
            try:
                if outcome == "blocked":
                    st.close(item_id, claimed["by"], "escalated", f"escalated: step {step.id} needs the user")
                else:
                    st.close(item_id, claimed["by"], "done", "completed",
                             result_block=result_block(reply, step.id, outcome))
            except Exception as exc:     # tracking must not end the run
                logger.warning("[workflow] could not close %s: %s", item_id, exc)
        history.append({"step": step.id, "outcome": outcome, "result": reply})
        yield {"type": "workflow_step", "step": step.id, "member": member.id, "outcome": outcome,
               "item_id": item_id, "content": f"Step {step.id}: {outcome}"}
        adv = run.advance(item_id, outcome)
        if adv.item_id is None:
            return {"status": RUN_STATUS[adv.target], "terminal": adv.target, "reason": adv.reason,
                    "trace": run.trace(), "result": reply}
        item_id = adv.item_id
    return {"status": "needs_input", "terminal": "needs_user",
            "reason": f"the workflow ran {MAX_STEPS} steps without finishing", "trace": run.trace(),
            "result": history[-1]["result"] if history else ""}
