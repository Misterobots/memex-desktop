"""Tests for the declared run mode — the thing the runtime was throwing away.

The client sends a flag *pair* per mode (`src/types/memex.ts` MODE_FLAGS) and its own
comment says the pair is the unit: either flag alone yields a build loop or a librarian
pass, neither of which is a Collective. The runtime dissolved the pair into independent
booleans before the orchestrator, so the orchestrator inferred the mode from prompt
wording. These pin the pair back into a name, and pin that a declared mode outranks the
text heuristics.
"""
import os
import sys

_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

from coordination.plan_rules import (  # noqa: E402
    ANSWER, ARTIFACT, CHAT, CODE, COLLECTIVE, GAUNTLET, PLAN, RESEARCH,
    decide_deliverable, resolve_mode,
)


def test_collective_is_the_pair_not_either_half():
    assert resolve_mode(swarm=True, research=True) == COLLECTIVE
    # The distinction the client's own table draws.
    assert resolve_mode(research=True) == RESEARCH
    assert resolve_mode(swarm=True) == COLLECTIVE  # legacy single-flag swarm


def test_the_other_mode_pairs_resolve_to_their_own_names():
    assert resolve_mode(swarm=True, ultraplan=True) == PLAN
    assert resolve_mode(swarm=True, gauntlet=True) == GAUNTLET
    assert resolve_mode(dev=True) == CODE
    assert resolve_mode() == CHAT


def test_a_debate_is_collective_whatever_rode_in_with_it():
    # 2026-10-06: "Debate it out" came back as a codebase build task.
    assert resolve_mode(dev=True, research=True, debate=True) == COLLECTIVE


def test_a_declared_mode_beats_a_prompt_that_reads_like_a_build():
    """The whole point: the user chose Collective, so a sentence containing "build" and
    "app" must not turn the run into an artifact request."""
    value, reason = decide_deliverable(
        "build a web app and assess it", run_mode=COLLECTIVE,
    )
    assert value == ANSWER
    assert reason.startswith("declared mode")


def test_code_mode_promises_an_artifact_regardless_of_wording():
    value, reason = decide_deliverable(
        "can you review the ordering here", run_mode=CODE,
    )
    assert value == ARTIFACT
    assert "declared mode" in reason


def test_without_a_declared_mode_the_inference_is_labelled_as_one():
    value, reason = decide_deliverable("analyse the failure modes", run_mode="")
    assert value == ANSWER
    assert reason.startswith("inferred:"), reason
    # Same prompt, declared Collective: identical outcome, different provenance.
    _, declared = decide_deliverable("analyse the failure modes", run_mode=COLLECTIVE)
    assert declared.startswith("declared mode")


def test_every_named_mode_is_decided_or_falls_through_loudly():
    for mode in (COLLECTIVE, RESEARCH, PLAN, CODE, GAUNTLET, CHAT):
        _, reason = decide_deliverable("do the thing", run_mode=mode)
        assert reason.startswith("declared mode"), f"{mode} fell through to inference"
    for mode in ("design", "workshop", "think", ""):
        _, reason = decide_deliverable("do the thing", run_mode=mode)
        assert reason.startswith("inferred:"), f"{mode} claimed a ruling it does not have"
