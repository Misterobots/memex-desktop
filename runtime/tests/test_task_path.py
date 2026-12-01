"""POST /v1/tasks is "run a task by hand in this project" and nothing more."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from coordination.plan_rules import CODE, PLAN, RESEARCH, resolve_mode  # noqa: E402

_TEXT = open(os.path.join(os.path.dirname(__file__), "..", "agents", "main.py"), encoding="utf-8").read()


def _slice(start: str, end: str) -> str:
    i = _TEXT.index(start)
    return _TEXT[i:_TEXT.index(end, i)]


def test_a_task_request_carries_a_prompt_a_project_and_a_branch_only():
    model = _slice("class CreateTaskRequest", "\n\n\n")
    for field in ("prompt", "dev_project_id", "branch"):
        assert f"{field}:" in model
    for mode_flag in ("research_mode", "ultraplan_mode", "swarm_mode", "gauntlet"):
        assert mode_flag not in model


def test_a_task_run_is_dispatched_as_plain_project_work():
    block = _slice("dispatch_kwargs = dict(", "\n    )")
    assert "dev_mode=True" in block
    for mode_kwarg in ("research_mode", "ultraplan_mode", "swarm_mode"):
        assert mode_kwarg not in block


def test_a_task_is_labelled_code():
    assert resolve_mode(dev=True) == CODE


def test_dev_is_not_a_mode_so_an_explicit_mode_beats_it():
    assert resolve_mode(research=True, dev=True) == RESEARCH
    assert resolve_mode(ultraplan=True, dev=True) == PLAN
