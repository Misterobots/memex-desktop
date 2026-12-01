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
    decide_deliverable, resolve_mode, should_prompt_project_routing,
    parse_explicit_perspectives,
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


def test_gauntlet_plan_only_is_an_answer_without_changing_artifact_default():
    assert decide_deliverable("assess this", run_mode=GAUNTLET)[0] == ARTIFACT
    value, reason = decide_deliverable("assess this", run_mode=GAUNTLET, plan_mode=True)
    assert value == ANSWER
    assert "plan-only" in reason


def test_durable_gauntlet_artifact_contract_survives_plan_mode_reentry():
    value, reason = decide_deliverable(
        "Resume checkpoint and create the required README",
        run_mode=GAUNTLET,
        plan_mode=True,
        gauntlet_contract=True,
    )
    assert value == ARTIFACT
    assert reason.startswith("declared mode")


def test_selected_host_folder_skips_redundant_project_routing_question():
    assert not should_prompt_project_routing(
        scope="codebase",
        deliverable=ARTIFACT,
        dev_mode=True,
        research_mode=False,
        skip_project_gate=False,
        plan_mode=False,
        debate_mode=False,
        selected_host_project=True,
    )
    assert should_prompt_project_routing(
        scope="codebase",
        deliverable=ARTIFACT,
        dev_mode=True,
        research_mode=False,
        skip_project_gate=False,
        plan_mode=False,
        debate_mode=False,
        selected_host_project=False,
    )


def test_a_selected_host_project_counts_as_attached_for_scope_contract():
    from coordination.plan_rules import enforce_scope_contract
    from coordination.workspace_ops import has_attached_project

    plan = {
        "scope": "codebase",
        "implementation_tasks": [{"role": "coder", "task": "Create README.md"}],
    }
    changes = enforce_scope_contract(
        plan, "Create README.md",
        has_repo=has_attached_project(repo_context=None, host_path=r"C:\Users\test\empty-project"),
    )
    assert plan["scope"] == "codebase"
    assert plan["implementation_tasks"] == [{"role": "coder", "task": "Create README.md"}]
    assert not any("scope" in change or "cleared" in change for change in changes)


def test_explicit_perspectives_keep_exact_user_requested_lenses():
    parsed = parse_explicit_perspectives(
        "Please compare these.\nPerspective A: ownership clarity.\n"
        "Perspective B: tracking completion."
    )
    assert [p["perspective_label"] for p in parsed] == [
        "Perspective A — ownership clarity",
        "Perspective B — tracking completion",
    ]
    assert [p["lens_description"] for p in parsed] == [
        "ownership clarity", "tracking completion",
    ]


def test_unstructured_perspective_mentions_do_not_invent_custom_lenses():
    assert parse_explicit_perspectives("Consider different perspectives on this.") == []


def test_explicit_perspective_list_accepts_numbered_lenses():
    parsed = parse_explicit_perspectives(
        "Use exactly two perspectives:\n1. ownership clarity\n2. tracking completion"
    )
    assert [p["lens_description"] for p in parsed] == [
        "ownership clarity", "tracking completion",
    ]


def test_explicit_inline_perspectives_preserve_requested_names_and_descriptions():
    prompt = (
        "Acceptance check: run exactly two perspectives for this question: "
        "(1) Operations, focused on clear ownership and sequencing; "
        "(2) QA, focused on test evidence and acceptance gates. "
        "Question: what is the smallest reliable pre-release checklist for a desktop app? "
        "Keep each perspective distinct, show the coordinator synthesis, and do not edit files or run commands."
    )
    parsed = parse_explicit_perspectives(prompt)
    assert [p["perspective_label"] for p in parsed] == ["Operations", "QA"]
    assert [p["lens_description"] for p in parsed] == [
        "focused on clear ownership and sequencing",
        "focused on test evidence and acceptance gates",
    ]
    assert [p["task"] for p in parsed] == [prompt, prompt]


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
