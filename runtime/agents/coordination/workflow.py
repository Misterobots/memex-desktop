"""Workflow specs (plan J1): a TeamSpec ``workflow:`` section run as a state machine over work items.

A workflow names a start step and its steps. Each step is done by one team member and maps the step's
outcome to the next step or to a terminal::

    workflow:
      start: build
      steps:
        - id: build
          member: builder
          on: {pass: critic, fail: critic}
        - id: critic
          member: critic
          on:
            pass: done
            fail: [{if: artifact, to: repair}, {to: needs_user}]
        - id: repair
          member: builder
          max_visits: 1
          on: {pass: recheck, fail: recheck}
        - id: recheck
          member: critic
          on: {pass: done, fail: needs_user}

- Outcomes: ``pass``, ``fail``, ``handoff`` and ``blocked``. A missing ``blocked`` goes to ``needs_user``; any
  other missing outcome is a validation error unless the step lists it.
- Terminals: ``done``, ``failed`` and ``needs_user``.
- A transition may be a list of ``{if: <flag>, to: <target>}`` branches, tried in order; the last needs no ``if``.
  Flags come from the run's context (e.g. ``artifact`` is false for an answer-only run).
- ``max_visits`` caps how often a step runs. Visiting it once more goes to ``needs_user``, so a loop always ends.

State lives in the run's work items, so ``trace`` and ``resume`` need nothing else. Every step visit is one item
(origin ``workflow``) whose body starts with ``workflow_step: <id>`` and, after the first, ``workflow_after:
<previous step>:<outcome>``. The previous item is the new item's parent.

Mined from the old ``workflow_engine.py`` (a dependency DAG): explicit terminal states and resume after a crash from
persisted state. Not kept: thread-pool fan-out and rollback, which work items and the executor already cover.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator

OUTCOMES = ("pass", "fail", "handoff", "blocked")
TERMINALS = ("done", "failed", "needs_user")
_STEP_RE = re.compile(r"^workflow_step:\s*(\S+)\s*$", re.M)
_AFTER_RE = re.compile(r"^workflow_after:\s*(\S+):(\S+)\s*$", re.M)


class Branch(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    if_: Optional[str] = Field(default=None, alias="if")
    to: str


Transition = Union[str, list[Branch]]


class Step(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]*$")
    member: str
    title: str = ""
    max_visits: Optional[int] = Field(default=None, ge=1, le=20)
    on: dict[str, Transition] = Field(default_factory=dict)

    @field_validator("on")
    @classmethod
    def _outcomes(cls, v):
        bad = sorted(set(v) - set(OUTCOMES))
        if bad:
            raise ValueError(f"unknown outcomes {bad}; use {list(OUTCOMES)}")
        return v


class Workflow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: str
    steps: list[Step] = Field(min_length=1)

    def step(self, step_id: str) -> Step | None:
        return next((s for s in self.steps if s.id == step_id), None)


def _targets(t: Transition) -> list[str]:
    return [t] if isinstance(t, str) else [b.to for b in t]


def validate(wf: Workflow, member_ids: set[str]) -> list[str]:
    """Every problem with a workflow, given the team's member ids."""
    issues: list[str] = []
    ids = [s.id for s in wf.steps]
    dupes = sorted({i for i in ids if ids.count(i) > 1})
    if dupes:
        issues.append(f"workflow: duplicate step ids {dupes}")
    known = set(ids) | set(TERMINALS)
    if wf.start not in ids:
        issues.append(f"workflow: start {wf.start!r} is not a step")
    for s in wf.steps:
        if s.member not in member_ids:
            issues.append(f"workflow: step {s.id} uses member {s.member!r}, which the team doesn't have")
        for outcome in ("pass", "fail"):
            if outcome not in s.on:
                issues.append(f"workflow: step {s.id} says nothing about {outcome}")
        for outcome, t in s.on.items():
            if isinstance(t, list):
                if not t:
                    issues.append(f"workflow: step {s.id} {outcome} has no branches")
                elif t[-1].if_ is not None:
                    issues.append(f"workflow: step {s.id} {outcome} needs a last branch without `if`")
            for target in _targets(t):
                if target not in known:
                    issues.append(f"workflow: step {s.id} {outcome} goes to unknown {target!r}")
    # Reachability from start, and every step must be able to reach a terminal.
    graph = {s.id: {x for t in s.on.values() for x in _targets(t)} | ({"needs_user"} if "blocked" not in s.on else set())
             for s in wf.steps}
    seen, todo = set(), [wf.start] if wf.start in graph else []
    while todo:
        n = todo.pop()
        if n in seen or n not in graph:
            continue
        seen.add(n)
        todo += list(graph[n])
    for s in wf.steps:
        if s.id not in seen:
            issues.append(f"workflow: step {s.id} can't be reached from {wf.start}")
    ends = set(TERMINALS)
    changed = True
    while changed:
        changed = False
        for n, outs in graph.items():
            if n not in ends and outs & ends:
                ends.add(n)
                changed = True
    for s in wf.steps:
        if s.id not in ends:
            issues.append(f"workflow: step {s.id} can never finish (no path to {'/'.join(TERMINALS)})")
    # A cycle must be bounded by max_visits on at least one of its steps.
    for s in wf.steps:
        if s.max_visits is None and _on_cycle(graph, s.id):
            cycle_steps = [x for x in graph if _on_cycle(graph, x) and _reaches(graph, s.id, x) and _reaches(graph, x, s.id)]
            if not any((wf.step(x) and wf.step(x).max_visits) for x in cycle_steps):
                issues.append(f"workflow: step {s.id} is on a loop with no max_visits, so it could run forever")
    return issues


def _reaches(graph, a, b) -> bool:
    seen, todo = set(), list(graph.get(a, ()))
    while todo:
        n = todo.pop()
        if n == b:
            return True
        if n in seen or n not in graph:
            continue
        seen.add(n)
        todo += list(graph[n])
    return False


def _on_cycle(graph, n) -> bool:
    return _reaches(graph, n, n)


def next_target(step: Step, outcome: str, context: dict | None = None) -> str:
    """Where a step's outcome leads. ``blocked`` with no rule goes to the user."""
    if outcome not in OUTCOMES:
        raise ValueError(f"unknown outcome {outcome!r}")
    t = step.on.get(outcome)
    if t is None:
        if outcome == "blocked":
            return "needs_user"
        raise ValueError(f"step {step.id} has no transition for {outcome}")
    if isinstance(t, str):
        return t
    ctx = context or {}
    for b in t:
        if b.if_ is None or bool(ctx.get(b.if_)):
            return b.to
    return "needs_user"


# -- running over work items -------------------------------------------------------------------------------------

def step_of(item: dict) -> tuple[str | None, tuple[str, str] | None]:
    """(step id, (previous step, outcome)) recorded in a workflow item's body."""
    body = item.get("body") or ""
    m, a = _STEP_RE.search(body), _AFTER_RE.search(body)
    return (m.group(1) if m else None), ((a.group(1), a.group(2)) if a else None)


@dataclass
class Advance:
    target: str                 # next step id, or a terminal
    item_id: str | None         # the new step's work item, when target is a step
    reason: str = ""


class WorkflowRun:
    """One run's workflow, persisted entirely in its work items."""

    def __init__(self, wf: Workflow, coordination_id: str, owner_id: str, members: dict[str, str], *,
                 task: str = "", context: dict | None = None, store=None):
        self.wf, self.run, self.owner, self.task = wf, coordination_id, str(owner_id), task
        self.members = members          # member id -> destination role for its items
        self.context = dict(context or {})
        if store is None:
            from work_items import store as _store
            store = _store
        self.store = store

    def _items(self) -> list[dict]:
        """The run's workflow items in path order: the root, then each item's child (timestamps can tie)."""
        rows = [i for i in self.store.list_items(self.run, self.owner) if i.get("origin") == "workflow"]
        ids = {i["item_id"] for i in rows}
        children = {i.get("parent_id"): i for i in rows if i.get("parent_id") in ids}
        roots = sorted((i for i in rows if i.get("parent_id") not in ids), key=lambda i: (i.get("created_at") or 0, i["item_id"]))
        ordered = []
        for root in roots:
            node = root
            while node is not None and node not in ordered:
                ordered.append(node)
                node = children.get(node["item_id"])
        return ordered

    def _create(self, step: Step, after: tuple[str, str] | None, parent: str | None) -> str:
        head = f"workflow_step: {step.id}\n" + (f"workflow_after: {after[0]}:{after[1]}\n" if after else "")
        return self.store.create(self.run, self.owner, title=step.title or f"{step.id}: {self.task}"[:200],
                                 body=head + "\n" + self.task, destination=self.members.get(step.member, step.member),
                                 parent_id=parent, origin="workflow")

    def start(self) -> str:
        if self._items():
            raise ValueError("this run's workflow has already started; use resume()")
        return self._create(self.wf.step(self.wf.start), None, None)

    def visits(self, step_id: str) -> int:
        return sum(1 for i in self._items() if step_of(i)[0] == step_id)

    def advance(self, item_id: str, outcome: str) -> Advance:
        """Record a step's outcome and open the next step's item (or report the terminal)."""
        item = next((i for i in self._items() if i["item_id"] == item_id), None)
        if item is None:
            raise ValueError(f"{item_id} is not a workflow item of this run")
        step_id, _ = step_of(item)
        if any(step_of(i)[1] and i.get("parent_id") == item_id for i in self._items()):
            raise ValueError(f"{item_id} has already been advanced")
        step = self.wf.step(step_id)
        target = next_target(step, outcome, self.context)
        if target in TERMINALS:
            return Advance(target, None, f"{step_id}:{outcome}")
        nxt = self.wf.step(target)
        if nxt.max_visits is not None and self.visits(target) >= nxt.max_visits:
            return Advance("needs_user", None, f"{target} already ran {nxt.max_visits} time(s)")
        return Advance(target, self._create(nxt, (step_id, outcome), item_id), f"{step_id}:{outcome}")

    def trace(self) -> list[dict]:
        """[{step, item_id, after}] in order: how the run moved through the workflow."""
        return [{"step": step_of(i)[0], "item_id": i["item_id"], "after": step_of(i)[1], "state": i.get("state")}
                for i in self._items()]

    def resume(self) -> dict | None:
        """The step to continue: the last item that hasn't been advanced, or None before start."""
        items = self._items()
        if not items:
            return None
        advanced = {i.get("parent_id") for i in items}
        last = next((i for i in reversed(items) if i["item_id"] not in advanced), items[-1])
        return {"step": step_of(last)[0], "item_id": last["item_id"], "state": last.get("state")}
