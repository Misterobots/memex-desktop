"""Running one harness process (H1; controls C9, C10, H0 sections 9-10).

``run(proc, adapter, caps)`` drives a started harness process until it ends or Memex stops it:

- caps (C10): the turn cap, the spend estimate and the wall clock are Memex's own, whatever the CLI does;
- silence: no stream output for policy.SILENCE_TIMEOUT_S stops it; time spent waiting on the user's approval doesn't
  count as silence (it has its own timeout);
- stop order (C9): terminate (SIGTERM to the process group) -> policy.KILL_GRACE_S grace -> kill (SIGKILL). The caller
  then removes the container;
- a stopped or failed run never reports success. ``status`` is "completed" only when the CLI finished its result on its
  own, without an error.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Callable, Optional, Protocol

from . import policy


class HarnessProcess(Protocol):
    def read_line(self, timeout: float) -> Optional[str]: ...   # None on timeout; raises EOFError at the end
    def terminate(self) -> None: ...                             # SIGTERM to the whole process group
    def kill(self) -> None: ...                                  # SIGKILL to the whole process group
    def alive(self) -> bool: ...


@dataclass
class Caps:
    max_turns: int = policy.DEFAULT_MAX_TURNS
    budget_usd: float = policy.DEFAULT_BUDGET_USD
    wall_clock_s: float = policy.DEFAULT_WALL_CLOCK_S
    silence_s: float = policy.SILENCE_TIMEOUT_S


@dataclass
class Result:
    status: str                 # completed | blocked | failed
    reason: str
    text: str = ""
    turns: int = 0
    spend_usd: float = 0.0
    stopped_by_memex: bool = False
    events: int = 0
    log: list = field(default_factory=list)


def stop(proc: HarnessProcess, *, grace: float = policy.KILL_GRACE_S, clock=time.monotonic, sleep=time.sleep) -> str:
    """SIGTERM, wait up to ``grace``, then SIGKILL. Returns how it ended ("terminated" or "killed")."""
    try:
        proc.terminate()
    except Exception:
        pass
    deadline = clock() + grace
    while clock() < deadline:
        if not proc.alive():
            return "terminated"
        sleep(0.2)
    try:
        proc.kill()
    except Exception:
        pass
    return "killed"


def run(proc: HarnessProcess, adapter, caps: Caps, *, publish: Callable[[dict], None] = lambda _d: None,
        approvals: Callable[[], int] | None = None, cancelled: Callable[[], bool] = lambda: False,
        clock=time.monotonic, sleep=time.sleep, poll_s: float = 1.0) -> Result:
    """Drive the process to its end, or stop it at the first cap. ``approvals()`` handles pending approval
    requests (blocking while the user decides) and returns how many it handled."""
    start = last_output = clock()
    events = 0
    why: str | None = None
    while True:
        now = clock()
        if cancelled():
            why = "the run was stopped"
        elif now - start > caps.wall_clock_s:
            why = f"it ran past the {int(caps.wall_clock_s // 60)}-minute limit"
        elif now - last_output > caps.silence_s:
            why = f"it produced no output for {int(caps.silence_s // 60)} minutes"
        if why:
            break
        if approvals is not None:
            handled = approvals()
            if handled:
                last_output = clock()  # waiting on the user is not silence
        try:
            line = proc.read_line(timeout=poll_s)
        except EOFError:
            break
        if line is None:
            continue
        for e in adapter.feed(line):
            publish(e)
            events += 1
        last_output = clock()
        if adapter.turns > caps.max_turns:
            why = f"it reached the {caps.max_turns}-turn limit"
            break
        if adapter.spend_usd > caps.budget_usd:
            why = f"its estimated spend passed US${caps.budget_usd:.2f}"
            break
    text = adapter.final_text or "\n".join(adapter.texts[-3:])
    common = dict(text=text, turns=adapter.turns, spend_usd=round(adapter.spend_usd, 4), events=events)
    if why:
        how = stop(proc, clock=clock, sleep=sleep)
        return Result("blocked", f"Memex stopped it: {why} ({how}).", stopped_by_memex=True, **common)
    if adapter.error:
        return Result("failed", f"The {adapter.runtime} run ended with an error: {adapter.error}", **common)
    if not adapter.finished:
        return Result("failed", f"The {adapter.runtime} process ended without a final result.", **common)
    return Result("completed", "finished", **common)
