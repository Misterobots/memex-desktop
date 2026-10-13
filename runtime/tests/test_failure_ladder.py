"""
Pins the owner's Collective failure ladder (ruled 2026-10-05) as executable behaviour.

The ruling: retry once with the failure folded into a corrected instruction; on a second
failure analyse the mode — programmatic gets one more correction then surfaces, a
permission / workspace / tooling fault surfaces at once, and a fault in the accuracy of
the work or a failed review is met by refining the request with additional guidance.

Pure functions, no imports, so this runs on a host without ollama — the same reason
plan_rules.py exists separately from decomposer.py.
"""
import os
import sys

import pytest

_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

from coordination.failure_ladder import (
    ACCURACY, PERMISSION, PROGRAMMATIC, STRUCTURE, SURFACE, TOOLING, UNKNOWN,
    NO_SUMMARY_SENTINEL, classify_failure_mode, corrected_instruction, failure_note,
    is_failed_result, is_no_summary, must_surface, next_action, WORKSPACE_ENV,
)

RETRY_CORRECTED, CORRECT, REFINE = "retry_corrected", "correct_and_retry", "refine_with_guidance"


# ── classification ─────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text,expected", [
    ("Permission denied: '/workspace/app/src'", PERMISSION),
    ("docker: command not found", TOOLING),
    ("Cannot connect to the Docker daemon", WORKSPACE_ENV),
    ("SyntaxError: unexpected token", PROGRAMMATIC),
    ("No such file or directory: '/workspace/src'", STRUCTURE),
    ("2 tests failed", ACCURACY),
    ("the model went off target", ACCURACY),
])
def test_failure_text_is_classified_into_the_right_mode(text, expected):
    assert classify_failure_mode(text) == expected


def test_a_red_test_suite_is_quality_not_missing_structure():
    # The owner's earlier ruling: a scaffolded project with failing checks must not be
    # mistaken for a project that does not exist, or it would enter the repair loop.
    mode = classify_failure_mode("AssertionError: expected 200 got 500 — 3 tests failed")
    assert mode == ACCURACY
    assert mode != STRUCTURE


def test_an_empty_result_or_a_failed_review_is_accuracy_even_without_text():
    assert classify_failure_mode("", empty_result=True) == ACCURACY
    assert classify_failure_mode("", review_failed=True) == ACCURACY


def test_unrecognised_text_is_unknown_rather_than_guessed():
    assert classify_failure_mode("something odd happened") == UNKNOWN


# ── the ladder ─────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("mode", [PERMISSION, TOOLING, WORKSPACE_ENV, PROGRAMMATIC,
                                  STRUCTURE, ACCURACY, UNKNOWN])
def test_the_first_failure_always_gets_one_corrected_retry(mode):
    # Analysis of the mode happens only "if an additional failure occurs".
    assert next_action(mode, 1) == RETRY_CORRECTED


@pytest.mark.parametrize("mode", [PERMISSION, TOOLING, WORKSPACE_ENV])
def test_environment_failures_surface_immediately_on_the_second_failure(mode):
    assert next_action(mode, 2) == SURFACE
    assert must_surface(mode)


def test_programmatic_gets_one_more_correction_then_surfaces():
    assert next_action(PROGRAMMATIC, 2) == CORRECT
    assert next_action(PROGRAMMATIC, 3) == SURFACE


def test_accuracy_is_met_with_refined_guidance_then_surfaces():
    assert next_action(ACCURACY, 2) == REFINE
    assert next_action(ACCURACY, 3) == SURFACE


def test_structure_repairs_rather_than_being_surfaced():
    # Resolves the collision between "missing structure is a repair" and "a workspace
    # issue is surfaced": re-runnable setup is repaired, an unusable environment is not.
    assert next_action(STRUCTURE, 2) == CORRECT
    assert not must_surface(STRUCTURE)
    assert must_surface(WORKSPACE_ENV)


def test_an_unclassifiable_failure_is_surfaced_not_looped_on():
    assert next_action(UNKNOWN, 2) == SURFACE


def test_the_ladder_is_bounded_for_every_mode():
    for mode in (PERMISSION, TOOLING, WORKSPACE_ENV, PROGRAMMATIC, STRUCTURE, ACCURACY, UNKNOWN):
        assert next_action(mode, 3) == SURFACE


def test_counting_zero_failures_is_a_bug_not_a_state():
    with pytest.raises(ValueError):
        next_action(ACCURACY, 0)


# --- The dead-call placeholder (2026-10-06) -------------------------------------
# Two perspective lenses died on an Ollama read timeout and came back holding the
# literal "(worker produced no summary)". Because that string is non-empty, the
# emptiness guard written to fix the previous report passed them to the matrix as
# findings and recorded the workers completed.

def test_the_sentinel_is_not_a_finding():
    assert is_no_summary(NO_SUMMARY_SENTINEL)
    assert is_no_summary("   ")
    assert is_no_summary("")
    assert is_no_summary(None)
    assert not is_no_summary("The regulatory picture is mixed because…")


def test_the_error_string_a_worker_raises_with_is_also_not_a_finding():
    # `_run_worker` turns a raised WorkerExecutionError into "ERROR: …" and returns it,
    # so judging only the sentinel still lets a dead worker through.
    assert is_failed_result("ERROR: Worker (coder) failed: no such file")
    assert is_failed_result(NO_SUMMARY_SENTINEL)
    assert not is_failed_result("Created src/, tests/ and config/ under /workspace/x")


def test_a_read_timeout_is_a_tooling_failure_not_an_unclassified_one():
    # Before this marker, the exact text that killed coord-c9c837d6 classified UNKNOWN,
    # which meant the coordinator had no word for it and took no action on it.
    err = ("HTTPConnectionPool(host='ollama', port=11434): Read timed out. "
           "(read timeout=300.0)")
    assert classify_failure_mode(err) == TOOLING
    # Still gets the one corrected retry every mode gets, then stops and asks.
    assert next_action(TOOLING, 1) == RETRY_CORRECTED
    assert next_action(TOOLING, 2) == SURFACE


def test_a_provider_refusing_the_model_is_tooling_not_accuracy():
    """Live 2026-10-06: three lenses died on a 404 from the inference engine and the mode
    defaulted to ACCURACY, so the coordinator spent two more refined retries against a
    model that is not installed and then reported that the *work* had not held up."""
    err = ("Worker (researcher) failed: 404 Client Error: Not Found for url: "
           "http://ollama:11434/api/chat")
    assert classify_failure_mode(err, empty_result=True) == TOOLING
    # One corrected retry, then stop and ask — not three attempts at the same 404.
    assert next_action(TOOLING, 1) == RETRY_CORRECTED
    assert next_action(TOOLING, 2) == SURFACE


def test_the_corrected_retry_carries_the_previous_failure():
    prompt = corrected_instruction(
        PROGRAMMATIC, task_text="Build the forecast model",
        error_text="SyntaxError: unexpected indent", attempt=1,
        project_root="/workspace/user_projects/bpaf",
    )
    assert "Build the forecast model" in prompt
    assert "SyntaxError: unexpected indent" in prompt
    assert "/workspace/user_projects/bpaf" in prompt
    # A second correction is told to change approach, not to repeat itself.
    later = corrected_instruction(
        PROGRAMMATIC, task_text="t", error_text="e", attempt=2,
    )
    assert "Do NOT repeat the same approach" in later


def test_every_mode_has_a_phrase_a_user_can_read():
    for mode in (PERMISSION, TOOLING, WORKSPACE_ENV, PROGRAMMATIC, STRUCTURE,
                 ACCURACY, UNKNOWN):
        assert failure_note(mode)
    assert "unclassified" in failure_note("nonsense-mode")

