"""Installing software goes through the user's approval, every time."""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from dev_harness import install_guard
from dev_harness.base import ProviderResult
from dev_harness.history import History, ToolCall
from dev_harness.loop import DevHarness

REQUEST = {"name": "hactool", "purpose": "Decrypt the NSO", "project_relevance": "Needed to read main",
           "source": "github.com/SciresM/hactool", "command": "apk add hactool"}


def test_run_command_refuses_installs_unless_approved_once(monkeypatch):
    from tools import sandbox_ops
    monkeypatch.setitem(sandbox_ops.TOOL_DISPATCH, "run_command", lambda args: "ran: " + args["command"])
    assert sandbox_ops.execute_tool("run_command", {"command": "pip install pynso"}) == install_guard.REFUSAL
    assert sandbox_ops.execute_tool("run_command", {"command": "pip list"}) == "ran: pip list"
    install_guard.allow_once("apk add file")
    assert sandbox_ops.execute_tool("run_command", {"command": "apk add file"}) == "ran: apk add file"
    # One approval, one install: the same command is refused the second time.
    assert sandbox_ops.execute_tool("run_command", {"command": "apk add file"}) == install_guard.REFUSAL


class _Router:
    def __init__(self):
        self.calls = 0

    def complete(self, _h, _t, _s):
        self.calls += 1
        if self.calls == 1:
            return ProviderResult(text="I need hactool.", tool_calls=[ToolCall("i1", "install_tool", dict(REQUEST))]), []
        return ProviderResult(text="Installed; continuing."), []


class _Approval:
    def __init__(self, decision):
        self.decision = decision

    def needs(self, name):
        return name == "install_tool"

    async def wait(self, *_a, **_k):
        return self.decision


def _run(decision, executed):
    router = _Router()

    async def execute(_cid, name, args):
        executed.append((name, args.get("command")))
        return "installed"

    async def go():
        return [c async for c in DevHarness(max_iterations=6).run(History(), [], execute, router, approval=_Approval(decision))]

    return router, asyncio.run(go())


def test_a_rejected_install_stops_and_restates_the_request():
    executed = []
    router, chunks = _run("denied", executed)
    assert executed == []                    # nothing was installed
    assert router.calls == 1                 # and the model was not asked to find another way
    reply = "".join(c.content for c in chunks if c.type == "content")
    assert "you rejected installing **hactool**" in reply
    for value in REQUEST.values():
        assert value in reply


def test_an_approved_install_runs_and_the_run_continues():
    executed = []
    router, chunks = _run("approved", executed)
    assert executed == [("install_tool", "apk add hactool")]
    assert router.calls == 2
