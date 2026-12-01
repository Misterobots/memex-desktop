"""E2: refocus injection in the DevHarness loop."""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

from dev_harness import compaction  # noqa: E402
from dev_harness.base import ProviderResult  # noqa: E402
from dev_harness.history import History, ToolCall, ToolResult, UserMessage  # noqa: E402
from dev_harness.loop import DevHarness, _REMINDER_NOTE, _REVIEW_NOTE  # noqa: E402
from dev_harness.progress import ProgressTracker, TurnSignals  # noqa: E402

REFOCUS_MARK = "## 1. Outcome"
GOOD_MAP = "\n".join(f"## {title}\n{key} filled" for key, title in compaction.SECTIONS)


def refocus_messages(history_turns):
    return [t.content for t in history_turns if isinstance(t, UserMessage) and REFOCUS_MARK in t.content]


def events(chunks, trigger=None):
    return [c for c in chunks if isinstance(c.data, dict) and c.data.get("type") == "refocus"
            and (trigger is None or c.data.get("trigger") == trigger)]


class Finisher:
    """Answers a restore-map request with a valid map, otherwise finishes."""

    def __init__(self):
        self.last = None

    def complete(self, history, tools, _state):
        if "restore map" in getattr(history.turns[-1], "content", ""):
            return ProviderResult(text=GOOD_MAP), []
        self.last = list(history.turns)
        return ProviderResult(text="Done."), []


def run(router, history, **kw):
    async def go():
        async def execute(*_a):
            return "Same file evidence"
        return [c async for c in DevHarness(**{"max_iterations": 3, **kw}).run(history, [], execute, router)]
    return asyncio.run(go())


def long_history(pairs=10, size=4000):
    h = History(system="sys")
    h.add_user("Add OAuth login")
    for i in range(pairs):
        h.add_assistant("", [ToolCall(f"c{i}", "read_file", {"path": f"f{i}.py"})])
        h.add_tool_results([ToolResult(f"c{i}", "read_file", "x" * size)])
    return h


def test_refocus_follows_compaction_once_as_an_automated_message():
    router = Finisher()
    chunks = run(router, long_history(), compact_at_tokens=1000, refocus_at_tokens=1000)
    assert len(events(chunks, "compaction")) == 1
    [msg] = refocus_messages(router.last)
    assert msg.startswith(_REMINDER_NOTE)
    assert not events(chunks, "token_threshold"), "the compaction refocus covers the threshold on that turn"


def test_token_threshold_injects_once_below_the_compaction_point():
    router = Finisher()
    chunks = run(router, long_history(pairs=3), compact_at_tokens=50_000, refocus_at_tokens=1000)
    assert len(events(chunks, "token_threshold")) == 1 and len(refocus_messages(router.last)) == 1


def test_refocus_can_be_turned_off_per_agent_spec():
    router = Finisher()
    chunks = run(router, long_history(), compact_at_tokens=1000, refocus=False)
    assert not events(chunks) and not refocus_messages(router.last)
    from specs.schema import Context
    assert Context().refocus is True and Context(refocus=False, refocus_at_tokens=8000).refocus_at_tokens == 8000


def test_flat_reward_refocuses_before_the_stuck_lever_and_verifier():
    class Repeating:
        def __init__(self):
            self.calls = 0

        def complete(self, history, tools, _state):
            self.calls += 1
            last = history.turns[-1] if history.turns else None
            if "final response turn" in getattr(last, "content", "").lower():
                return ProviderResult(text="Summary."), []
            return ProviderResult(tool_calls=[ToolCall(f"r{self.calls}", "read_file", {"path": "same.txt"})]), []

    chunks = run(Repeating(), History(), max_iterations=8)
    kinds = [("refocus" if c in events(chunks) else c.type) for c in chunks if c in events(chunks) or c.type == "stuck"]
    assert kinds == ["refocus", "stuck"], "refocus comes first, once; the stuck lever still fires on schedule"


def test_first_verifier_correction_carries_the_refocus_in_one_review_message():
    class Router:
        def __init__(self):
            self.calls, self.seen = 0, []

        def complete(self, history, tools, _state):
            self.calls += 1
            self.seen.append(list(history.turns))
            return ProviderResult(text=f"Answer {self.calls}."), []

        def review_progress(self, objective, request, evidence, answer=""):
            decision = "correct" if answer == "Answer 1." else "accept"
            return SimpleNamespace(decision=decision, reason="the answer ignores the CSRF requirement",
                                   next_action="add the CSRF token", evidence_ids=[])

    router = Router()
    h = History(system="sys")
    h.add_user("Add OAuth login")
    run(router, h, max_iterations=4)
    reviews = [t.content for t in router.seen[1] if isinstance(t, UserMessage) and t.content.startswith(_REVIEW_NOTE)]
    assert len(reviews) == 1, "one combined message, not a review plus a separate refocus"
    assert "add the CSRF token" in reviews[0] and REFOCUS_MARK in reviews[0]


def test_tracker_flat_is_the_early_signal():
    t = ProgressTracker()
    t.record(TurnSignals(new_evidence=1))
    t.record(TurnSignals())
    assert not t.flat()
    t.record(TurnSignals())
    assert t.flat() and not t.stuck()
