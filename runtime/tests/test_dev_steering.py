"""Steering: mid-run user messages reach the loop at the next turn boundary."""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from dev_harness import steering  # noqa: E402


def test_push_requires_an_active_run():
    k = steering.key("u", "s-none")
    assert steering.push(k, "hello") is False


def test_messages_queue_and_drain_once():
    k = steering.key("u", "s1")
    steering.open_run(k)
    assert steering.push(k, "use pytest, not unittest")
    assert steering.push(k, "  ") is False
    assert steering.push(k, "skip the docs")
    assert steering.take(k) == ["use pytest, not unittest", "skip the docs"]
    assert steering.take(k) == []
    steering.close_run(k)
    assert steering.push(k, "late") is False


def test_close_returns_unused_messages():
    k = steering.key("u", "s2")
    steering.open_run(k)
    steering.push(k, "too late")
    assert steering.close_run(k) == ["too late"]


def test_user_turn_carries_the_words():
    text = steering.as_user_turn(["focus on the parser"])
    assert "focus on the parser" in text
    assert "Steering from the user" in text


def test_loop_adds_steering_before_the_next_model_turn():
    from dev_harness.base import ProviderResult
    from dev_harness.history import History, ToolCall, UserMessage
    from dev_harness.loop import DevHarness

    seen = []
    inbox = []

    class Router:
        calls = 0

        def complete(self, history, _tools, _state):
            Router.calls += 1
            seen.append([t.content for t in history.turns if isinstance(t, UserMessage)])
            if Router.calls == 1:
                inbox.append("only touch src/")
                return ProviderResult(text="Looking.", tool_calls=[ToolCall("c1", "read_file", {"path": "a"})]), []
            return ProviderResult(text="Done, keeping to src/ as you asked."), []

    async def execute(_cid, _name, _args):
        return "contents"

    def take():
        out = list(inbox)
        inbox.clear()
        return out

    async def run():
        h = History()
        h.add_user("fix the bug")
        return [c async for c in DevHarness(max_iterations=5).run(h, [], execute, Router(), steering=take)]

    chunks = asyncio.run(run())
    assert any("only touch src/" in m for m in seen[1])
    assert not any("only touch src/" in m for m in seen[0])
    assert any(c.type == "status" and "Steering received" in c.content for c in chunks)
