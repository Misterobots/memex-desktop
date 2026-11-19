from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

from conversation_compaction import compact_messages
from dev_harness.base import ProviderResult
from dev_harness.history import History, ToolCall, UserMessage
from dev_harness.loop import DevHarness


class ScriptedRouter:
    def __init__(self):
        self.calls = 0

    def complete(self, _history, _tools, _state):
        self.calls += 1
        if self.calls == 1:
            return ProviderResult(
                text="I will update the file.",
                tool_calls=[ToolCall("call-1", "write_file", {"path": "a.txt", "content": "ok"})],
            ), []
        return ProviderResult(text="Done."), []


class Approval:
    def needs(self, name):
        return name == "write_file"

    async def wait(self, _call_id, _tool_name="", _arguments=None):
        return "approved"


class Gate:
    def check(self, _name):
        return True, ""


def test_repeated_evidence_pulls_the_stuck_lever_before_iteration_cap():
    class RepeatingRouter:
        def __init__(self):
            self.calls = 0

        def complete(self, history, tools, _state):
            self.calls += 1
            if history.turns and isinstance(history.turns[-1], UserMessage) and "final response turn" in history.turns[-1].content.lower():
                assert tools == []
                return ProviderResult(text="Summary from collected evidence."), []
            return ProviderResult(tool_calls=[ToolCall(
                f"read-{self.calls}", "read_file", {"path": "same.txt"}
            )]), []

    router = RepeatingRouter()
    async def execute(_call_id, _name, _args):
        return "Same file evidence"

    async def run():
        return [chunk async for chunk in DevHarness(max_iterations=8).run(
            History(), [], execute, router,
        )]

    chunks = asyncio.run(run())
    # One useful read, then three repeats with nothing new: the stuck lever pulls,
    # the run summarizes, and the user gets the choice instead of a silent wrap-up.
    assert router.calls == 5
    assert any(chunk.type == "stuck" for chunk in chunks)
    assert any(chunk.content == "Summary from collected evidence." for chunk in chunks)
    card = next(chunk for chunk in chunks if chunk.type == "clarification_card")
    labels = [o["label"] for o in card.data["clarification"]["options"]]
    assert labels == ["Continue with a tweak", "Continue as is", "Stop here"]
    rewards = [chunk.data["reward"] for chunk in chunks if chunk.type == "reward" and chunk.data["stage"] == "turn"]
    assert rewards[0] > 0 and all(r < 0 for r in rewards[1:])


def test_empty_model_turn_gets_one_answer_retry_then_error():
    class EmptyThenAnswerRouter:
        def __init__(self, always_empty=False):
            self.calls = 0
            self.always_empty = always_empty

        def complete(self, *_args):
            self.calls += 1
            if self.always_empty or self.calls == 1:
                return ProviderResult(), []
            return ProviderResult(text="Answer from the guide."), []

    async def execute(*_args):
        raise AssertionError("No tool should execute")

    async def run(router):
        return [chunk async for chunk in DevHarness(max_iterations=4).run(History(), [], execute, router)]

    router = EmptyThenAnswerRouter()
    chunks = asyncio.run(run(router))
    assert router.calls == 2
    assert any(chunk.content == "Answer from the guide." for chunk in chunks)
    assert not any(chunk.type == "error" for chunk in chunks)

    empty_router = EmptyThenAnswerRouter(always_empty=True)
    chunks = asyncio.run(run(empty_router))
    assert empty_router.calls == 2
    assert chunks[-1].type == "error"


def test_approved_tool_checkpoint_resume_and_compaction_boundary():
    history = History(system="system")
    history.add_user("update the file")
    checkpoint_states = []
    executed = []

    async def checkpoint(status, turn, pending, error):
        checkpoint_states.append((status, turn, [p["call_id"] for p in pending], error))
        return True

    async def execute(call_id, name, args):
        executed.append((call_id, name, args))
        return "written"

    async def run():
        return [
            chunk async for chunk in DevHarness(max_iterations=3).run(
                history,
                tools=[],
                tool_executor=execute,
                router=ScriptedRouter(),
                approval=Approval(),
                gate=Gate(),
                checkpoint=checkpoint,
            )
        ]

    chunks = asyncio.run(run())
    restored = History.from_checkpoint(history.to_checkpoint())
    compacted = compact_messages([
        {"role": "user", "content": "one"},
        {"role": "assistant", "content": "two"},
        {"role": "user", "content": "three"},
        {"role": "assistant", "content": "four"},
        {"role": "user", "content": "five"},
        {"role": "assistant", "content": "six"},
        {"role": "user", "content": "tail"},
    ], "continue from the approved file edit")

    assert executed == [("call-1", "write_file", {"path": "a.txt", "content": "ok"})]
    assert [chunk.type for chunk in chunks].count("tool_approval_needed") == 1
    assert checkpoint_states[0][0] == "awaiting_tools"
    assert checkpoint_states[1][0] == "recovery_required"
    assert checkpoint_states[-2][0] == "running"
    assert checkpoint_states[-1][0] == "completed"
    assert restored.to_checkpoint() == history.to_checkpoint()
    assert compacted[0]["role"] == "system"
    assert compacted[-1]["content"] == "tail"


def test_approval_is_registered_before_client_can_answer():
    class ImmediateApproval:
        def __init__(self):
            self.registered = set()
            self.decisions = {}

        def needs(self, name):
            return True

        def prepare(self, call_id, name, arguments):
            self.registered.add(call_id)

        async def wait(self, call_id, name, arguments):
            return self.decisions[call_id]

    async def run():
        approval = ImmediateApproval()
        executed = []
        async def execute(call_id, name, arguments):
            assert approval.decisions[call_id] == "approved"
            executed.append(call_id)
            return "written"
        async for chunk in DevHarness(max_iterations=3).run(
            History(), [], execute, ScriptedRouter(), approval=approval,
        ):
            if chunk.type == "tool_approval_needed":
                assert chunk.tool_call_id in approval.registered
                assert not executed
                approval.decisions[chunk.tool_call_id] = "approved"
        assert executed == ["call-1"]
    asyncio.run(run())


def test_planning_then_one_failed_command_does_not_force_synthesis():
    # Run 9bf0b163: TodoWrite, then three `file` calls that failed ("command not found").
    # Planning counted as a stall, so one failed batch ended the run before any step ran.
    class PlanThenFailRouter:
        def __init__(self):
            self.calls = 0

        def complete(self, history, tools, _state):
            self.calls += 1
            if self.calls == 1:
                return ProviderResult(tool_calls=[ToolCall("plan", "TodoWrite", {"todos": []})]), []
            if self.calls == 2:
                return ProviderResult(tool_calls=[ToolCall("f", "run_command", {"command": "file main"})]), []
            if self.calls == 3:
                return ProviderResult(tool_calls=[ToolCall("x", "run_command", {"command": "xxd main"})]), []
            return ProviderResult(text="Header is NSO0."), []

    async def execute(_call_id, name, args):
        if name == "TodoWrite":
            return "Updated todo list (0/8 complete)."
        if args.get("command", "").startswith("file"):
            return "[exit 127] bash: line 1: file: command not found"
        return "00000000: 4e53 4f30  NSO0"

    router = PlanThenFailRouter()

    async def run():
        return [chunk async for chunk in DevHarness(max_iterations=8).run(History(), [], execute, router)]

    chunks = asyncio.run(run())
    assert not any(chunk.type == "synthesis_triggered" for chunk in chunks)
    assert router.calls == 4
    assert any(chunk.content == "Header is NSO0." for chunk in chunks)

def test_relabelled_binary_dump_is_not_new_evidence():
    from dev_harness.loop import _evidence_facts
    assert _evidence_facts('First 16 bytes: 0100000030010000dd821c7e3b9d0d33') == _evidence_facts('Header dump: 0100000030010000dd821c7e3b9d0d33')
    assert _evidence_facts('Header dump: 0200000030010000dd821c7e3b9d0d33') != _evidence_facts('Header dump: 0100000030010000dd821c7e3b9d0d33')
