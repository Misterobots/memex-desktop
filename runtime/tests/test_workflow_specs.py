"""J1: TeamSpec workflows: validation, a state machine over work items, trace and resume, and Gauntlet as a workflow."""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

import specs.runtime as rt
from coordination.workflow import Workflow, WorkflowRun, next_target, validate
from modules.registry import ModuleRegistry
from specs import SpecRegistry
from specs.schema import TeamSpec
from work_items import store

REPO = Path(__file__).resolve().parents[2]
GAUNTLET = yaml.safe_load((REPO / "modules/gauntlet/specs/teams/gauntlet.yaml").read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()


def gauntlet_run(run_id="coord-wf", artifact=True) -> WorkflowRun:
    wf = Workflow.model_validate(GAUNTLET["workflow"])
    return WorkflowRun(wf, run_id, "alice", {"builder": "coder", "critic": "verifier"}, task="Add auth",
                       context={"artifact": artifact})


def drive(run: WorkflowRun, outcomes: list[str]) -> tuple[list[str], str]:
    """Feed step outcomes in order; return the steps visited and the terminal."""
    item = run.start()
    for outcome in outcomes:
        adv = run.advance(item, outcome)
        if adv.item_id is None:
            return [t["step"] for t in run.trace()], adv.target
        item = adv.item_id
    raise AssertionError("outcomes ran out before a terminal")


# Golden traces: what orchestrator.py's Gauntlet does today for each critic history (plan J1 equivalence).
#   critic PASS                         -> done
#   critic FAIL, artifact run           -> one repair, one recheck: PASS -> done, FAIL -> needs_input
#   critic FAIL, answer-only run        -> needs_input, no repair
GOLDEN = [
    (True, ["pass", "pass"], ["build", "critic"], "done"),
    (True, ["pass", "fail", "pass", "pass"], ["build", "critic", "repair", "recheck"], "done"),
    (True, ["pass", "fail", "pass", "fail"], ["build", "critic", "repair", "recheck"], "needs_user"),
    (True, ["fail", "fail", "fail", "fail"], ["build", "critic", "repair", "recheck"], "needs_user"),
    (False, ["pass", "fail"], ["build", "critic"], "needs_user"),
    (False, ["pass", "pass"], ["build", "critic"], "done"),
]


@pytest.mark.parametrize("artifact,outcomes,steps,terminal", GOLDEN)
def test_gauntlet_as_a_workflow_matches_todays_gauntlet(artifact, outcomes, steps, terminal):
    assert drive(gauntlet_run(artifact=artifact), outcomes) == (steps, terminal)


def test_the_shipped_gauntlet_team_loads_with_its_workflow(tmp_path, monkeypatch):
    reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=tmp_path / "u", context=rt._context())
    team = reg.team("gauntlet:gauntlet").team
    assert team.workflow is not None and team.workflow.start == "build"
    assert team.loop.params["max_repair_rounds"] == 1 == team.workflow.step("repair").max_visits


def test_items_record_the_path_and_resume_after_a_restart():
    run = gauntlet_run("coord-resume")
    first = run.start()
    critic = run.advance(first, "pass").item_id
    # "Restart": a fresh WorkflowRun reads the same items.
    again = gauntlet_run("coord-resume")
    assert again.resume() == {"step": "critic", "item_id": critic, "state": "open"}
    assert [(t["step"], t["after"]) for t in again.trace()] == [("build", None), ("critic", ("build", "pass"))]
    items = {i["item_id"]: i for i in store.list_items("coord-resume", "alice")}
    assert items[critic]["parent_id"] == first and items[critic]["origin"] == "workflow"
    assert items[critic]["destination"] == "verifier"
    with pytest.raises(ValueError):
        again.advance(first, "pass")  # already advanced
    with pytest.raises(ValueError):
        again.start()


def test_max_visits_ends_a_loop_at_the_user():
    wf = Workflow.model_validate({"start": "a", "steps": [
        {"id": "a", "member": "m", "on": {"pass": "done", "fail": "b"}},
        {"id": "b", "member": "m", "max_visits": 2, "on": {"pass": "a", "fail": "a"}}]})
    run = WorkflowRun(wf, "coord-loop", "alice", {"m": "coder"})
    steps, terminal = drive(run, ["fail", "pass", "fail", "pass", "fail"])
    assert terminal == "needs_user" and steps.count("b") == 2


def test_validation_names_every_problem():
    wf = Workflow.model_validate({"start": "x", "steps": [
        {"id": "a", "member": "ghost", "on": {"pass": "nowhere"}},
        {"id": "b", "member": "m", "on": {"pass": "c", "fail": "c", "blocked": "c"}},
        {"id": "c", "member": "m", "on": {"pass": "b", "fail": "b", "blocked": "b"}},
        {"id": "d", "member": "m", "on": {"pass": "done", "fail": [{"if": "artifact", "to": "done"}]}}]})
    issues = "\n".join(validate(wf, {"m"}))
    for expected in ["start 'x' is not a step", "member 'ghost'", "unknown 'nowhere'", "says nothing about fail",
                     "can't be reached", "can never finish", "last branch without `if`"]:
        assert expected in issues, expected
    loop = Workflow.model_validate({"start": "a", "steps": [
        {"id": "a", "member": "m", "on": {"pass": "b", "fail": "done"}},
        {"id": "b", "member": "m", "on": {"pass": "a", "fail": "done"}}]})
    assert any("could run forever" in i for i in validate(loop, {"m"}))


def test_team_spec_rejects_a_bad_workflow_and_needs_one_for_loop_kind_workflow():
    base = {k: v for k, v in GAUNTLET.items() if k != "workflow"}
    with pytest.raises(ValueError, match="needs a workflow"):
        TeamSpec.model_validate({**base, "loop": {"kind": "workflow"}})
    bad = {**GAUNTLET, "workflow": {"start": "build", "steps": [{"id": "build", "member": "nobody", "on": {"pass": "done", "fail": "done"}}]}}
    with pytest.raises(ValueError, match="nobody"):
        TeamSpec.model_validate(bad)
    assert TeamSpec.model_validate({**GAUNTLET, "loop": {"kind": "workflow"}}).workflow is not None


def test_blocked_without_a_rule_goes_to_the_user():
    step = Workflow.model_validate(GAUNTLET["workflow"]).step("build")
    assert next_target(step, "blocked") == "needs_user"
    with pytest.raises(ValueError):
        next_target(step, "maybe")
