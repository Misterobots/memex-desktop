"""J1 (second half): the orchestrator drives a team's workflow, one claimed work item per step."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

import specs.runtime as rt
from coordination.workflow import Workflow
from coordination.workflow_driver import parse_outcome, run_team_workflow, workflow_team
from modules.registry import ModuleRegistry
from specs import SpecRegistry
from work_items import store

REPO = Path(__file__).resolve().parents[2]
GAUNTLET = yaml.safe_load((REPO / "modules/gauntlet/specs/teams/gauntlet.yaml").read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()


def team():
    members = [SimpleNamespace(id="builder", agent=SimpleNamespace(role="coder")),
               SimpleNamespace(id="critic", agent=SimpleNamespace(role="verifier"))]
    return SimpleNamespace(team=SimpleNamespace(workflow=Workflow.model_validate(GAUNTLET["workflow"])), members=members)


def drive(replies: list[str], artifact=True, run_id="coord-drv"):
    seen, events = [], []
    it = iter(replies)

    def step(member, role, prompt, *, claim):
        claim(f"w-{len(seen) + 1}")
        seen.append((member.id, role, prompt))
        yield {"type": "heartbeat"}
        return next(it), True

    gen = run_team_workflow(team(), coordination_id=run_id, owner_id="alice", task="Add auth",
                            context={"artifact": artifact}, run_step=step)
    try:
        while True:
            events.append(next(gen))
    except StopIteration as stop:
        return stop.value, seen, events


def test_parse_outcome():
    assert parse_outcome("did it\nOUTCOME: fail", True) == "fail"
    assert parse_outcome("**OUTCOME:** Pass", True) == "pass"
    assert parse_outcome("OUTCOME: fail\nretried\nOUTCOME: pass", True) == "pass"
    assert parse_outcome("no line", True) == "pass"
    assert parse_outcome("", True) == "fail"
    assert parse_outcome("crashed", False) == "fail"


def test_pass_path_runs_build_then_critic_and_completes():
    result, seen, events = drive(["built\nOUTCOME: pass", "looks right\nOUTCOME: pass"])
    assert result["status"] == "completed" and result["terminal"] == "done"
    assert [s[0] for s in seen] == ["builder", "critic"]
    assert "OUTCOME: <" in seen[0][2] and "Add auth" in seen[0][2]
    assert "built" in seen[1][2]              # the critic sees the builder's reply
    assert [e["outcome"] for e in events if e["type"] == "workflow_step"] == ["pass", "pass"]
    items = store.list_items("coord-drv", "alice")
    assert {i["state"] for i in items} == {"done"} and {i["claimed_by"] for i in items} == {"w-1", "w-2"}


def test_critic_fail_repairs_once_then_asks_the_user():
    result, seen, _ = drive(["OUTCOME: pass", "OUTCOME: fail", "fixed\nOUTCOME: pass", "OUTCOME: fail"])
    assert [s[0] for s in seen] == ["builder", "critic", "builder", "critic"]
    assert result["status"] == "needs_input" and result["terminal"] == "needs_user"
    assert [t["step"] for t in result["trace"]] == ["build", "critic", "repair", "recheck"]


def test_blocked_escalates_the_item_and_stops_at_the_user():
    result, _, _ = drive(["OUTCOME: blocked"])
    assert result["status"] == "needs_input"
    assert store.list_items("coord-drv", "alice")[0]["state"] == "escalated"


def test_only_workflow_teams_take_the_workflow_path(tmp_path, monkeypatch):
    user = tmp_path / "u"
    (user / "teams").mkdir(parents=True)
    reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=user, context=rt._context())
    assert workflow_team("gauntlet", reg=reg) is None          # shipped Gauntlet keeps its own loop
    assert workflow_team("code", reg=reg) is None
    (user / "teams" / "gauntlet.yaml").write_text(yaml.safe_dump(
        {"spec": "team/1", "id": "gauntlet", "version": "1.0.0", "name": "Gauntlet", "extends": "gauntlet:gauntlet",
         "loop": {"kind": "workflow"}}), encoding="utf-8")
    reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=user, context=rt._context())
    t = workflow_team("gauntlet", reg=reg)
    assert t is not None and t.team.workflow.start == "build"
    monkeypatch.setattr(rt, "get_registry", lambda refresh=False: reg)
    assert rt.direct_task_team_problem("user:gauntlet") is None
    assert "can't be started" in rt.direct_task_team_problem("core:plan")
