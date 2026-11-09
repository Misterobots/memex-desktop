"""
Guards for the Collective scope contract — the rule that an analytical request stays
analytical no matter what the decomposition model returned.

Why this is a separate module rather than assertions against decomposer.py: that module
imports `ollama` at module level, so it cannot be imported on a host without it (the same
wall that stops tests/test_coordinator_memory.py collecting). plan_rules.py holds the
contract and imports nothing, so the rule is testable where the tests run.

The defect these pin, from the 2026-10-05 recording and the run after it: Collective
turned "analyze this data file for forecasting" into a software project with coder and
devops steps. Two deterministic overrides caused it — an empty implementation list was
refilled with an invented architect task for *every* scope, and the schema demanded
"1-4 implementation tasks" unconditionally while defining scope='external' as "no code
changes". A mode that only holds when the model complies is not a mode.
"""
import os
import sys

import pytest

_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

from coordination.plan_rules import (
    CODEBASE, EXTERNAL, enforce_scope_contract, reads_as_analysis, reads_as_build,
)

# The actual prompt from the run the owner reported, quoted from the recording's chat pane.
FORECASTING_PROMPT = "please view the BRAF_Heatmap.txt and forecast the outlook for 2027"


def plan(scope=CODEBASE, research=None, impl=None):
    return {
        "scope": scope,
        "research_tasks": research if research is not None else [{"role": "researcher", "task": "look"}],
        "implementation_tasks": impl if impl is not None else [],
        "verification_criteria": ["c"],
    }


BUILDING = [{"role": "coder", "task": "Implement the model"}, {"role": "devops", "task": "Deploy it"}]


# ── the phrasing tests the contract keys on ────────────────────────────────────

def test_the_reported_prompt_reads_as_analysis_not_as_a_build():
    assert reads_as_analysis(FORECASTING_PROMPT)
    assert not reads_as_build(FORECASTING_PROMPT)


def test_a_real_build_request_is_not_mistaken_for_analysis():
    assert reads_as_build("build a dashboard app that charts this data")
    assert not reads_as_analysis("fix the login bug in the auth module")


# ── the contract itself ────────────────────────────────────────────────────────

def test_build_steps_are_dropped_when_the_request_is_analysis():
    p = plan(scope=CODEBASE, impl=BUILDING)
    fixes = enforce_scope_contract(p, FORECASTING_PROMPT)
    assert p["scope"] == EXTERNAL
    assert p["implementation_tasks"] == []
    assert any("scope 'codebase' → 'external'" in f for f in fixes)
    assert any("cleared 2 implementation task" in f for f in fixes)


def test_a_correct_empty_implementation_list_is_never_refilled_for_analysis():
    # This is the exact override that caused the report: the model returned [] and the
    # code invented {"role": "architect", "task": <the user's own prompt>}.
    p = plan(scope=EXTERNAL, impl=[])
    enforce_scope_contract(p, FORECASTING_PROMPT)
    assert p["implementation_tasks"] == []


def test_a_codebase_run_still_gets_its_missing_step_supplied():
    p = plan(scope=CODEBASE, impl=[], research=[{"role": "researcher", "task": "x"}])
    fixes = enforce_scope_contract(p, "build a todo app from scratch")
    assert [t["role"] for t in p["implementation_tasks"]] == ["architect"]
    assert any("supplied the architect step" in f for f in fixes)


def test_a_repo_linked_run_is_not_downgraded_by_phrasing_alone():
    p = plan(scope=CODEBASE, impl=BUILDING)
    enforce_scope_contract(p, "review the auth flow and assess its risks", has_repo=True)
    assert p["scope"] == CODEBASE
    assert len(p["implementation_tasks"]) == 2


def test_analysis_phrasing_does_not_strip_a_request_that_also_asks_for_an_artifact():
    p = plan(scope=CODEBASE, impl=BUILDING)
    enforce_scope_contract(p, "analyze the data and build a dashboard app for it")
    assert p["scope"] == CODEBASE
    assert len(p["implementation_tasks"]) == 2


def test_a_missing_research_task_is_still_supplied():
    p = plan(scope=EXTERNAL, research=[])
    fixes = enforce_scope_contract(p, FORECASTING_PROMPT)
    assert [t["role"] for t in p["research_tasks"]] == ["researcher"]
    assert any("default research task" in f for f in fixes)


def test_corrections_are_reported_never_swallowed():
    # A silent fix is how the mode drifts back without anyone noticing.
    p = plan(scope=CODEBASE, impl=BUILDING)
    assert enforce_scope_contract(p, FORECASTING_PROMPT), "adjustments must be returned"
    clean = plan(scope=EXTERNAL, impl=[], research=[{"role": "researcher", "task": "x"}])
    assert enforce_scope_contract(clean, FORECASTING_PROMPT) == []


@pytest.mark.parametrize("scope", [EXTERNAL, "unknown", None])
def test_no_scope_other_than_codebase_can_carry_build_roles(scope):
    p = plan(scope=scope, impl=[{"role": "coder", "task": "t"}])
    enforce_scope_contract(p, "forecast the outlook", has_repo=True)
    assert p["implementation_tasks"] == []


def test_code_implementation_does_not_invent_research_work():
    from coordination.plan_rules import enforce_scope_contract
    plan = {"scope": "codebase", "implementation_tasks": [{"role": "coder", "task": "Run temporary script"}], "research_tasks": []}
    enforce_scope_contract(plan, "Write a Python script to calculate 385")
    assert plan["research_tasks"] == []
