"""Tests for the deliverable contract — one decision, read by every build-path action.

Owner ruling behind it: an activated mode must stick for the whole run, and Collective is
not a software-project generator. The 2026-10-05 fix corrected the plan's shape; these pin
the promise the phases act on, so a later stage cannot quietly turn an answer into a build.
"""
import os
import sys

import pytest

_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

from coordination.plan_rules import ANSWER, ARTIFACT, decide_deliverable  # noqa: E402


def test_a_forecast_prompt_promises_an_answer():
    value, reason = decide_deliverable(
        "please view the BPAF_Heatmap.txt data and forecast the outlook for 2027")
    assert value == ANSWER
    assert reason


def test_an_explicit_build_request_promises_an_artifact():
    assert decide_deliverable("build a web app for tracking heat stress")[0] == ARTIFACT


def test_research_mode_holds_unless_the_prompt_asks_for_an_artifact():
    assert decide_deliverable("analyse the failure modes", research_mode=True)[0] == ANSWER
    assert decide_deliverable("build a dashboard", research_mode=True)[0] == ARTIFACT


def test_a_debate_writes_nothing_however_the_topic_is_phrased():
    # The 2026-10-06 defect: "Debate it out" on a project matrix got gated as a build
    # because the word "project" was in the re-entry prompt.
    value, reason = decide_deliverable(
        "Resolve the contested points identified in the BPAF_Heatmap project's research "
        "phase by analyzing and synthesizing the findings",
        debate_mode=True,
    )
    assert value == ANSWER
    assert "debate" in reason.lower()


def test_a_repo_attached_for_analysis_is_still_an_answer():
    assert decide_deliverable(
        "review this repo for race conditions", has_repo=True, scope="codebase",
    )[0] == ANSWER


def test_a_repo_attached_for_work_is_an_artifact():
    assert decide_deliverable(
        "add retry handling to the job runner", has_repo=True, scope="codebase",
    )[0] == ARTIFACT


def test_scope_alone_never_makes_it_an_artifact():
    """The decomposer reaches for scope='codebase' whenever the schema offers it, so the
    label is not evidence of intent. This is the drift the contract has to survive."""
    assert decide_deliverable(
        "assess whether the numbers in this file support the claim", scope="codebase",
    )[0] == ANSWER


def test_the_reason_is_always_stated():
    for kwargs in ({}, {"research_mode": True}, {"debate_mode": True},
                   {"has_repo": True, "scope": "codebase"}):
        value, reason = decide_deliverable("do the thing", **kwargs)
        assert value in (ANSWER, ARTIFACT)
        assert reason and isinstance(reason, str)
