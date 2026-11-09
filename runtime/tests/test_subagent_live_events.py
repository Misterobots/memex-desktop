"""Exercise the production Task runner without booting the web application."""
import pytest
import ast
import asyncio
import logging
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))
from dev_harness.history import StreamChunk


@pytest.mark.parametrize("fail", [False, True])
def test_task_publishes_before_completion_without_replaying_events(monkeypatch, fail):
    import dev_harness.loop
    import dev_harness.router
    source = Path(__file__).resolve().parents[1] / "agents" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    node = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "_run_subagent")
    namespace = {
        "_asyncio": asyncio, "time": time, "logger": logging.getLogger(__name__),
        "_build_dev_providers": lambda *args: (None, []),
        "DEV_TOOL_DEFINITIONS": [], "_MAX_SUBAGENT_ITERS": 3,
        "_brief": lambda value, limit=120: str(value)[:limit],
    }
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(source), "exec"), namespace)

    async def run():
        release = asyncio.Event()
        seen = asyncio.Queue()
        class Harness:
            def __init__(self, **kwargs): pass
            async def run(self, *args, **kwargs):
                yield StreamChunk(type="generation_delta", data={"channel": "thinking", "text": "Published thinking"})
                yield StreamChunk(type="tool_start", tool_name="read_file", tool_input={"path": "a.txt"}, tool_call_id="t1")
                await release.wait()
                if fail:
                    yield StreamChunk(type="error", content="Model stream interrupted")
                    return
                yield StreamChunk(type="tool_result", tool_name="read_file", content="evidence", tool_call_id="t1")
                yield StreamChunk(type="content", content="Completed")
        monkeypatch.setattr(dev_harness.loop, "DevHarness", Harness)
        monkeypatch.setattr(dev_harness.router, "ModelRouter", lambda **kwargs: None)
        task = asyncio.create_task(namespace["_run_subagent"]("owner", "model", "Read", "Read", "general", None, event_sink=seen.put_nowait))
        first = [await asyncio.wait_for(seen.get(), 1) for _ in range(3)]
        assert not task.done()
        assert first[0].data["status"] == "running"
        assert first[1].data["channel"] == "thinking"
        assert first[2].data["tool_input"] == {"path": "a.txt"}
        release.set()
        summary, replay = await asyncio.wait_for(task, 1)
        assert ("Model stream interrupted" in summary) if fail else summary == "Completed"
        assert replay == []
        remaining = []
        while not seen.empty(): remaining.append(seen.get_nowait())
        assert remaining[-1].data["status"] == ("failed" if fail else "completed")
        if not fail:
            assert any(c.data.get("tool_output") == "evidence" for c in remaining)
    asyncio.run(run())


def test_approval_endpoints_enforce_owner_and_reject_expired_requests(monkeypatch):
    from fastapi import HTTPException, Request
    from dev_harness import approval_service
    monkeypatch.setattr(approval_service, "decide", lambda **kwargs: None)
    source = Path(__file__).resolve().parents[1] / "agents" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    nodes = [n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name in {"approve_tool_call", "deny_tool_call"}]
    for node in nodes: node.decorator_list = []
    namespace = {"Request": Request, "HTTPException": HTTPException, "logger": logging.getLogger(__name__),
                 "_approval_owners": {}, "_approval_events": {}, "_approval_decisions": {},
                 "_request_is_admin": lambda request: False}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), namespace)
    class Client:
        def __init__(self, owner): self.headers = {"X-authentik-username": owner}
        async def json(self): return {}
    async def run():
        for name, approved in [("approve_tool_call", True), ("deny_tool_call", False)]:
            endpoint = namespace[name]
            ready = asyncio.Event()
            namespace["_approval_owners"]["call"] = "owner"
            namespace["_approval_events"]["call"] = ready
            try:
                await endpoint("call", Client("other"))
                raise AssertionError("cross-owner approval succeeded")
            except HTTPException as error: assert error.status_code == 403
            assert not ready.is_set()
            assert await endpoint("call", Client("owner")) == {"ok": True}
            assert ready.is_set()
            assert namespace["_approval_decisions"].pop("call") is approved
            try:
                await endpoint("call", Client("owner"))
                raise AssertionError("expired approval succeeded")
            except HTTPException as error: assert error.status_code == 404
    asyncio.run(run())


def test_task_subagent_applies_persona_and_framework(monkeypatch):
    import dev_harness.loop
    import dev_harness.router
    source = Path(__file__).resolve().parents[1] / "agents" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    node = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "_run_subagent")
    namespace = {
        "_asyncio": asyncio, "time": time, "logger": logging.getLogger(__name__),
        "_build_dev_providers": lambda *args: (None, []),
        "DEV_TOOL_DEFINITIONS": [], "_MAX_SUBAGENT_ITERS": 3,
        "_brief": lambda value, limit=120: str(value)[:limit],
    }
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(source), "exec"), namespace)

    captured_history = []
    class Harness:
        def __init__(self, **kwargs): pass
        async def run(self, history, *args, **kwargs):
            captured_history.append(history)
            yield StreamChunk(type="content", content="Verified properly")

    monkeypatch.setattr(dev_harness.loop, "DevHarness", Harness)
    monkeypatch.setattr(dev_harness.router, "ModelRouter", lambda **kwargs: None)

    async def run():
        seen = asyncio.Queue()
        task = asyncio.create_task(namespace["_run_subagent"](
            "owner", "model", "Verify code", "Check edge cases", "verifier", None,
            event_sink=seen.put_nowait, framework="falsification"
        ))
        summary, _ = await asyncio.wait_for(task, 1)
        assert summary == "Verified properly"
        assert len(captured_history) == 1
        subagent_system = captured_history[0].system
        assert "YOUR ASSIGNED FRAMEWORK: Falsification Testing" in subagent_system
        assert "LICENSED MOVES" in subagent_system
        first_event = await seen.get()
        assert first_event.data["framework"] == "falsification"
        assert first_event.data["role"] == "verifier"
    asyncio.run(run())
