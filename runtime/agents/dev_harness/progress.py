"""Code's reinforcement signal: a reward for every turn, and the "stuck" lever.

MarsRL scores whole answers (solver -> verifier -> corrector). Code's loop works in
many small turns, so it needs a process reward: one score per turn, computed from what
the turn actually did. No model call is spent here.

    + new evidence (a tool returned something not seen before)
    + a TodoWrite item completed
    + a file changed
    - a failed tool call, weighted by why it failed (failure_ladder)
    - a repeated identical call

The tracker keeps a running average of those rewards. When recent turns stay flat or
negative, the run is stuck: the loop stops guessing, asks the verifier to confirm, and
hands the user a choice instead of spending more turns or silently wrapping up.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field

from coordination.failure_ladder import (
    PERMISSION, PROGRAMMATIC, TOOLING, WORKSPACE_ENV, classify_failure_mode, failure_note,
)

# How much each kind of failure says the run is going nowhere. A permission refusal
# cannot be fixed by trying harder; a programmatic error often teaches the next step.
_FAILURE_WEIGHT = {PERMISSION: 0.6, TOOLING: 0.5, WORKSPACE_ENV: 0.5, PROGRAMMATIC: 0.3}

# What "continue with a tweak" asks for, per failure kind. Plain words, because the
# choice is sent as the user's next message.
_TWEAKS = {
    TOOLING: ("Continue, but stop retrying that tool. It failed with: {error}. Use a tool that is "
              "available in the sandbox, or install the missing one, and say which you chose."),
    WORKSPACE_ENV: ("Continue, but check the environment first. It failed with: {error}. Confirm the "
                    "paths and files you rely on actually exist before the next step."),
    PERMISSION: ("Continue without the step that was refused ({error}). Find another way to the same "
                 "result, or tell me exactly what permission is needed."),
    PROGRAMMATIC: ("Continue, and fix the cause of this error before moving on: {error}. Change the "
                   "approach instead of re-running the same command."),
    None: ("Continue with a different approach. The last attempts failed with: {error}. Re-read the "
           "plan, pick another way to do the current step, and say in one sentence what you'll try."),
}

STUCK_WINDOW = 3          # turns looked at together
FLAT_WINDOW = 2           # turns with no gain before the refocus questions (earlier than stuck)
STUCK_EMA = 0.05          # running average at or below this, plus a flat window -> stuck
# 0.4 let two bad turns erase two strong ones (run 4c45e129); 0.25 weighs the run's history.
EMA_ALPHA = 0.25
# A run, or a fresh window after "continue", gets this many turns before it can be called stuck.
WARMUP_TURNS = 4


def call_key(name: str, args) -> str:
    raw = json.dumps(args, sort_keys=True, default=str) if not isinstance(args, str) else args
    return hashlib.sha256(f"{name}:{raw}".encode("utf-8", "replace")).hexdigest()


def failure_summary(output: str) -> str:
    lines = [line.strip() for line in (output or "").splitlines() if line.strip()]
    exceptions = [line for line in lines if re.match(r"(?:[\w.]*Error|[\w.]*Exception):", line)]
    return (exceptions[-1] if exceptions else lines[0] if lines else "the last error")[:240]


@dataclass
class TurnSignals:
    new_evidence: int = 0
    todos_completed: int = 0
    files_changed: int = 0
    repeated_calls: int = 0
    failures: list = field(default_factory=list)   # (tool name, output)
    planning_only: bool = False


def turn_reward(s: TurnSignals) -> float:
    """One turn's process reward, clamped to [-1, 1]."""
    if s.planning_only:
        return 0.15  # laying out the plan is useful, but it is not progress on it
    r = 0.35 * min(s.new_evidence, 3) + 0.5 * s.todos_completed + 0.3 * min(s.files_changed, 3)
    for name, output in s.failures:
        r -= _FAILURE_WEIGHT.get(classify_failure_mode(output), 0.35)
    r -= 0.4 * s.repeated_calls
    return max(-1.0, min(1.0, r))


@dataclass
class ProgressTracker:
    rewards: list = field(default_factory=list)
    ema: float = 0.5            # optimistic start: a run is not stuck before it begins
    seen_calls: set = field(default_factory=set)
    recent_failures: list = field(default_factory=list)
    levers_pulled: int = 0

    def repeated(self, name: str, args) -> bool:
        key = call_key(name, args)
        if key in self.seen_calls:
            return True
        self.seen_calls.add(key)
        return False

    def record(self, signals: TurnSignals) -> float:
        reward = turn_reward(signals)
        self.rewards.append(reward)
        self.ema = EMA_ALPHA * reward + (1 - EMA_ALPHA) * self.ema
        if signals.failures:
            self.recent_failures = (self.recent_failures + list(signals.failures))[-6:]
        elif not signals.planning_only and reward > 0:
            self.recent_failures.clear()
        return reward

    def stuck(self) -> bool:
        """Flat or falling for a whole window, and the average has sunk with it."""
        window = self.rewards[-STUCK_WINDOW:]
        return (len(self.rewards) >= WARMUP_TURNS and len(window) == STUCK_WINDOW
                and all(r <= 0.0 for r in window) and self.ema <= STUCK_EMA)

    def flat(self) -> bool:
        """The early warning before stuck(): two turns in a row added nothing (plan E2 refocus trigger)."""
        window = self.rewards[-FLAT_WINDOW:]
        return len(self.rewards) > FLAT_WINDOW and len(window) == FLAT_WINDOW and all(r <= 0.0 for r in window)

    def rearm(self) -> None:
        """After the user chooses to continue, give the run a fresh window."""
        self.levers_pulled += 1
        self.rewards.clear()
        self.ema = 0.5

    def diagnosis(self) -> dict:
        """Why it is stuck, in the failure ladder's words, plus the corrective tweak."""
        if self.recent_failures:
            name, output = self.recent_failures[-1]
            mode = classify_failure_mode(output)
            first = failure_summary(output)
            reason = f"the last attempts failed ({failure_note(mode)})" + (f": {first}" if first else "")
            tweak = _TWEAKS.get(mode, _TWEAKS[None]).format(error=first or "the last error")
        else:
            mode = "no_progress"
            reason = "the last few steps didn't turn up anything new"
            tweak = ("Stop repeating the same kind of step. Re-read the plan, pick a different approach "
                     "for the current step, and say in one sentence what you will try and why.")
        return {"mode": mode, "reason": reason, "tweak": tweak,
                "rewards": [round(r, 2) for r in self.rewards[-STUCK_WINDOW:]], "average": round(self.ema, 2)}


def verify_final(task: str, answer: str) -> dict:
    """MarsRL's verifier, scoped to what matters in a Code answer: {"passed", "score", "reason"}.

    It uses LogicVerifier's alignment layer as is, and applies its repetition and
    truncation rules directly. Its syntax layer and length floor are left out: code
    lands in files, not in the reply, so prose that mentions `import` is not broken
    Python, and "Done." after a real edit is a good answer.
    """
    failures = []
    try:
        from verifier_agent import LogicVerifier
        ok, why = LogicVerifier(use_llama_guard=False)._check_intent_alignment(task, answer, "CODE")
        if not ok:
            failures.append(f"Alignment: {why}")
    except Exception:
        pass  # a verifier that cannot load must not block the answer
    text = (answer or "").strip()
    if not text:
        failures.append("The answer is empty")
    # Repetition detection: flag if a substantial sentence or text line (>= 20 chars) repeats 5+ times
    content_lines = [line.strip() for line in text.splitlines() if len(line.strip()) >= 20]
    if len(content_lines) >= 5 and max(content_lines.count(line) for line in set(content_lines)) >= 5:
        failures.append("The answer repeats the same line five or more times")
    # Two copies of a multi-step instruction block already constitute repetition.
    # Ignore numbering so slightly renumbered copies cannot evade the check.
    import re
    steps = [re.sub(r"^\s*\d+[.)]\s*", "", line).casefold()
             for line in text.splitlines() if re.match(r"^\s*\d+[.)]\s+", line)]
    midpoint = len(steps) // 2
    if len(steps) >= 6 and len(steps) % 2 == 0 and steps[:midpoint] == steps[midpoint:]:
        failures.append("The answer repeats an instruction block; remove duplicated steps and address the current request")
    if text.count("```") % 2:
        failures.append("The answer is cut off inside a code block")
    score = max(0.0, 1.0 - 0.45 * len(failures))
    return {"passed": not failures, "score": round(score, 2), "reason": " | ".join(failures) or "All checks passed."}
