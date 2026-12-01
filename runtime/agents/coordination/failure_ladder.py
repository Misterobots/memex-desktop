"""
coordination/failure_ladder.py — the owner's failure policy for Collective, ruled 2026-10-05.

Verbatim intent: "the coordinator should retry the step once with the failure folded into
a corrected instruction; if an additional failure occurs, then the coordinator should
analyze the failure mode. If the failure is syntax or programmatic in nature, make the
correction once more, then retry and if that results a failure then surface to the user
for a decision. If the failure is a permissions issue, workspace issue, or a tooling issue
then it should be surfaced to the user. If the failure is on the accuracy of work returned
or fails review, then the coordinator should refine the request to the agent with RL and
additional guidance."

Kept as pure functions in a module with no imports so the ladder can be tested where the
tests run: orchestrator.py and decomposer.py both pull in `ollama` at module level and
cannot be imported on a host without it.

One collision in the two rulings, resolved here and worth confirming: an earlier ruling said
a *missing project structure* is a repair, while this one says a *workspace issue* is
surfaced. They are treated as different failures — setup that can be re-run is a repair, an
environment that cannot be written to is not the coordinator's to work around. `structure`
therefore repairs; `workspace_env` surfaces.
"""
from __future__ import annotations

PERMISSION = "permission"
TOOLING = "tooling"
WORKSPACE_ENV = "workspace_env"
PROGRAMMATIC = "programmatic"
ACCURACY = "accuracy"
STRUCTURE = "structure"
UNKNOWN = "unknown"

SURFACE = "surface"
RETRY_CORRECTED = "retry_corrected"
CORRECT_AND_RETRY = "correct_and_retry"
REFINE_WITH_GUIDANCE = "refine_with_guidance"

# What devharness_worker returns when the model call itself died, so the join produced
# nothing. It is a NON-EMPTY string, which is the whole trap: `if result.strip()` reads
# as a finding. It lives here, next to `is_no_summary`, so the producer and every
# consumer import one definition — duplicated literals drifted apart on 2026-10-06 and
# two dead lenses were fed to the coordinator as analysis.
NO_SUMMARY_SENTINEL = "(worker produced no summary)"


def is_no_summary(text) -> bool:
    """True when `text` is not a finding: blank, whitespace, or the dead-call sentinel."""
    stripped = (text or "").strip()
    return not stripped or stripped == NO_SUMMARY_SENTINEL


def is_failed_result(text) -> bool:
    """True when a worker's return value carries no work.

    Three shapes reach the coordinator, and all three mean "nothing was produced":
    blank, the sentinel, and the `ERROR: …` string that `_run_worker` returns after it
    catches a worker exception. Judging only emptiness — which is what the 2026-10-06
    first pass did — still let a dead worker through, because its placeholder is text.
    """
    stripped = (text or "").strip()
    return is_no_summary(stripped) or stripped.startswith("ERROR:")


def failure_note(mode: str) -> str:
    """How the coordinator describes a failure mode to a human, in one clause."""
    return {
        PERMISSION: "a permissions problem",
        TOOLING: "a tooling or inference-engine problem",
        WORKSPACE_ENV: "a workspace or environment problem",
        PROGRAMMATIC: "an error in the work itself",
        ACCURACY: "work that did not hold up",
        STRUCTURE: "a project structure that was not in place",
        UNKNOWN: "an unclassified failure",
    }.get(mode, "an unclassified failure")


def corrected_instruction(mode: str, *, task_text: str, error_text: str,
                         attempt: int, project_root: str = "") -> str:
    """The retry prompt body: the same task, with the failure folded into it.

    The owner's ladder requires the retry to be *corrected*, not merely repeated, so the
    previous error has to be in the instruction. `attempt` 1 gets a plain fold-in; a later
    attempt (programmatic mode's second correction) is told to change approach rather than
    re-run the same steps, which is what distinguishes it from a retry.
    """
    head = (
        f"[RETRY {attempt} — PREVIOUS ATTEMPT FAILED]\n"
        f"{task_text}\n\n"
        f"The previous attempt did not succeed. Its failure was: "
        f"{(error_text or 'no error text — it returned nothing')[:400]}\n"
    )
    if attempt > 1:
        head += (
            "Do NOT repeat the same approach that produced that failure. Change it: "
            "verify the precondition yourself before relying on it, and show the evidence "
            "that your result is real.\n"
        )
    else:
        head += (
            "Fix the cause of that failure, then complete the task for real.\n"
        )
    if project_root:
        head += f"Work under this project root: {project_root}\n"
    return head + "\n"


# Ordered: the first group whose marker appears wins, so the narrow, unambiguous
# vocabularies come before the loose ones.
_MODE_MARKERS = (
    (PERMISSION, (
        "permission denied", "operation not permitted", "access denied", "access is denied", "eacces",
        "read-only file system", "unauthorized", "forbidden", "epipe",
        "not allowed", "insufficient privileges",
    )),
    (TOOLING, (
        "no such tool", "unknown tool", "tool not available", "tool not found",
        "command not found", "not installed", "module not found", "nomodulenotfound",
        "no module named", "[exit 127]", "externally-managed-environment",
        "cannot find module", "no available model", "model not found",
        "docker is not", "exec not found",
        # A read timeout against the inference engine is the machinery failing, not the
        # agent's work failing. It was unclassified until 2026-10-06, when two perspective
        # lenses died on `Read timed out (read timeout=300.0)` and the coordinator had no
        # word for it, so it neither retried them nor said anything to the user.
        "read timed out", "readtimeout", "timed out", "timeout", "server error",
        "bad gateway", "service unavailable", "connection reset", "max retries",
        # A provider answering 4xx is the engine refusing the request — typically a model
        # that is not pulled on the host it was routed to. Proven live 2026-10-06: three
        # perspective lenses died on `404 Client Error: Not Found for url:
        # http://ollama:11434/api/chat`, no marker matched, and `empty_result` defaulted
        # the mode to ACCURACY — so the coordinator "refined the guidance" twice against
        # a model that does not exist, and then told the user the work had not held up.
        "client error", "for url:", "model is not available", "no models found",
        # The activity-gated stream watchdog (providers/streaming.py) says "silent", and a
        # silent stream is the engine stopping, not the agent's work being wrong.
        "stream silent",
    )),
    (WORKSPACE_ENV, (
        "cannot connect", "connection refused", "container is not running",
        "no space left", "device or resource busy", "is not mounted",
        "sandbox unreachable", "worktree", "lock timeout",
    )),
    (STRUCTURE, (
        "no such file", "does not exist", "not a directory", "filenotfounderror",
        "notfounderror", "is empty", "no project", "not initialized",
        "no evidence of required directories", "only contains empty",
    )),
    (PROGRAMMATIC, (
        "syntaxerror", "indentationerror", "typeerror", "valueerror", "nameerror",
        "attributeerror", "indexerror", "keyerror", "traceback", "failed to parse",
        "invalid json", "compilation failed", "compile error", "build failed",
        "unexpected token", "unterminated",
    )),
)

# A review verdict against the work itself is an accuracy failure, not a crash. A red
# test suite belongs here and NOT under PROGRAMMATIC: per the owner's earlier ruling, a
# failing check on a project that does exist is a quality signal, and must not be
# treated as the same event as a missing structure.
_ACCURACY_MARKERS = (
    "does not meet", "did not meet", "fails review", "failed review", "incomplete",
    "incorrect", "inaccurate", "no actual files", "not found in the workspace",
    "missing critical", "does not answer", "off target", "wrong direction",
    "tests failed", "test failed", "assertionerror", "failed checks", "suite failed",
    "failing test",
)


def classify_failure_mode(error_text: str = "", *, empty_result: bool = False,
                          review_failed: bool = False) -> str:
    """Name what kind of failure this is, from the error and the verdict.

    `empty_result` and `review_failed` are inputs because the recorder cannot always see
    a cause: a worker that returns nothing, or work the verifier rejected, is a failure
    *of the work*, which the ladder treats differently from a crash.
    """
    lowered = (error_text or "").lower()
    for mode, markers in _MODE_MARKERS:
        if any(marker in lowered for marker in markers):
            return mode
    if empty_result or review_failed or any(m in lowered for m in _ACCURACY_MARKERS):
        return ACCURACY
    return UNKNOWN


def next_action(mode: str, attempts_used: int, *, max_attempts: int = 3) -> str:
    """What the coordinator does next, given how many attempts have already happened.

    The first failure always gets one corrected retry regardless of mode — the owner's
    ruling analyses the mode only "if an additional failure occurs". After that the mode
    decides: environment-shaped failures stop immediately, programmatic and accuracy
    failures get exactly one more attempt on a corrected or refined instruction, and
    anything that cannot be classified is surfaced rather than looped on.
    """
    if attempts_used < 1:
        raise ValueError("attempts_used counts failures already made; got 0")
    if attempts_used == 1:
        return RETRY_CORRECTED
    if mode in (PERMISSION, TOOLING, WORKSPACE_ENV, UNKNOWN):
        return SURFACE
    if attempts_used >= max_attempts:
        return SURFACE
    if mode == ACCURACY:
        return REFINE_WITH_GUIDANCE
    # programmatic, and structure: both are re-runnable work rather than a verdict on
    # the agent's judgement. Structure keeps its own repair step; programmatic gets a
    # corrected instruction.
    return CORRECT_AND_RETRY


def must_surface(mode: str) -> bool:
    """True when no retry is permitted for this mode at all — the user decides."""
    return mode in (PERMISSION, TOOLING, WORKSPACE_ENV)
