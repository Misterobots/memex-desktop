"""
Drives the DevHarness worker loop with a fake harness, so the event contract can be
proved without a model, a sandbox, or a ten-minute run.

This is the guard for the defect in the 2026-10-05 recording: every Pioneer card sat on
"Waiting for the first update…" while its worker ran, because the events emitted here
(a) carried no worker_id, so the desktop dropped them as control-plane narration, and
(b) were collected and flushed only after the worker returned. Both properties are
asserted below — attribution on every event, and delivery while the run is still going.

dev_harness and the provider are patched into sys.modules for the duration of the call
only; _run_async imports them inside its own body, so the patch has to be live at call
time rather than at import time.
"""
import asyncio
import os
import queue
import sys
import types
from contextlib import contextmanager
from unittest.mock import patch

import pytest

_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

PIONEER = {"name": "Knuth", "full_name": "Donald Knuth", "motto": "Premature optimization is the root of all evil"}


class Chunk:
    """Stand-in for dev_harness.history.StreamChunk, same attribute surface."""

    def __init__(self, type_, content="", **kw):
        self.type = type_
        self.content = content
        self.data = kw.get("data")
        self.agent_name = kw.get("agent_name")
        self.event_type = kw.get("event_type")
        self.tool_name = kw.get("tool_name")
        self.tool_call_id = kw.get("tool_call_id")
        self.tool_input = kw.get("tool_input")
        self.tool_progress = None
        self.artifacts = None


class History:
    def __init__(self, system=None, turns=None):
        self.system = system
        self.turns = turns or []


class UserMessage:
    def __init__(self, content):
        self.content = content


class ModelRouter:
    def __init__(self, **kw):
        pass


class OllamaProvider:
    def __init__(self, model=None, **kw):
        self.model = model


@contextmanager
def _fake_modules(chunks, boom):
    """Swap in a DevHarness that replays `chunks`, recording the queue depth per yield."""
    q = queue.Queue()
    observed = []

    class FakeHarness:
        def __init__(self, max_iterations=16, **_kw):
            pass

        async def run(self, history, tool_defs, exec_fn, router):
            # A worker that ignores the return-block reminder: the retry pass yields nothing.
            if any(getattr(t, "content", "").startswith("[Automated reminder") for t in history.turns):
                return
            for ch in chunks:
                observed.append(q.qsize())
                yield ch
            if boom is not None:
                raise boom

    history_mod = types.ModuleType("dev_harness.history")
    history_mod.History, history_mod.UserMessage, history_mod.StreamChunk = History, UserMessage, Chunk
    loop_mod = types.ModuleType("dev_harness.loop")
    loop_mod.DevHarness = FakeHarness
    router_mod = types.ModuleType("dev_harness.router")
    router_mod.ModelRouter = ModelRouter
    provider_mod = types.ModuleType("providers.ollama_provider")
    provider_mod.OllamaProvider = OllamaProvider
    coordination_mod = types.ModuleType("providers.coordination_client")
    coordination_mod.devharness_provider = lambda model, host, **kw: OllamaProvider(model=model, **kw)
    modules = {
        "dev_harness": types.ModuleType("dev_harness"),
        "dev_harness.history": history_mod,
        "dev_harness.loop": loop_mod,
        "dev_harness.router": router_mod,
        "providers": types.ModuleType("providers"),
        "providers.ollama_provider": provider_mod,
        "providers.coordination_client": coordination_mod,
    }
    with patch.dict(sys.modules, modules):
        yield q, observed


def run_worker(chunks, boom=None, *, pioneer=PIONEER, worker_id="w-42"):
    """Run one fake worker turn and report what it published, in order."""
    from coordination.devharness_worker import _run_async
    # These tests count queue depth to prove streaming order; guidance layers (B11) are
    # tested in test_guidance_layers.py and would add an event here.
    with _fake_modules(chunks, boom) as (q, observed), \
            patch("specs.runtime.guidance_layers", lambda *a, **k: []):
        error = None
        summary = None
        try:
            summary = asyncio.run(_run_async(
                session_id="s-1", file_change_queue=q, role="coder",
                system_prompt="you are a coder", model="qwen3:14b", tool_defs=[],
                prompt="Set up the initial codebase with boilerplate",
                pioneer=pioneer, worker_id=worker_id,
            ))
        except BaseException as exc:
            error = exc
    events = []
    while True:
        try:
            events.append(q.get_nowait())
        except queue.Empty:
            break
    return {"events": events, "observed": observed, "summary": summary, "error": error}


def _kinds(events):
    return [(ev.get("type"), ev.get("event_type")) for ev in events]


def test_every_event_carries_the_worker_that_produced_it():
    output = "Successfully wrote /workspace/user_projects/app/src/index.js"
    out = run_worker([
        Chunk("content", "I will "),
        Chunk("content", "create the entry file. "),
        Chunk("tool_start", "", tool_name="write_file",
              tool_input={"path": "/workspace/user_projects/app/src/index.js"}, tool_call_id="call-1"),
        Chunk("tool_result", output, tool_name="write_file", tool_call_id="call-1"),
    ])
    assert out["events"], "the worker published nothing at all"
    for ev in out["events"]:
        assert ev.get("worker_id") == "w-42", ev
        assert ev.get("pioneer_name") == "Knuth", ev
    kinds = _kinds(out["events"])
    assert ("agent_event", "status") in kinds        # the Started line
    assert ("tool_start", None) in kinds             # the write itself
    assert ("tool_result", None) in kinds
    assert ("agent_event", "progress") in kinds      # user-facing response prose
    start = next(ev for ev in out["events"] if ev["type"] == "tool_start")
    result = next(ev for ev in out["events"] if ev["type"] == "tool_result")
    assert start["tool_input"] == {"path": "/workspace/user_projects/app/src/index.js"}
    assert start["tool_call_id"] == "call-1"
    assert result["content"] == output and result["tool_call_id"] == "call-1"


def test_a_tool_event_names_the_path_it_touched():
    out = run_worker([Chunk("tool_start", "", tool_name="write_file",
                            tool_input={"path": "/workspace/user_projects/app/src/index.js"})])
    tool_start = [ev for ev in out["events"] if ev["type"] == "tool_start"][0]
    assert tool_start["content"] == "write_file /workspace/user_projects/app/src/index.js"


def test_prose_between_two_boundaries_is_preserved_as_progress():
    out = run_worker([
        Chunk("content", "planning "),
        Chunk("tool_start", "", tool_name="write_file", tool_input={"path": "/workspace/a"}),
        Chunk("content", "more "),
        Chunk("content", "reasoning"),
    ])
    progress = [ev["content"] for ev in out["events"] if ev.get("event_type") == "progress"]
    assert progress == ["planning ", "more ", "reasoning"]
    assert out["summary"] == "planning more reasoning"


def test_events_are_published_while_the_run_is_still_going():
    # The old code collected everything and flushed it after asyncio.run returned, so
    # the queue was empty at every yield point and the desktop saw one burst at the end.
    out = run_worker([
        Chunk("tool_start", "", tool_name="read_file", tool_input={"path": "/workspace/x"}),
        Chunk("tool_result", "ok", tool_name="read_file"),
    ])
    assert out["observed"] == [1, 2], out["observed"]


def test_a_failing_run_raises_a_classified_error_after_saying_so_on_the_wire():
    boom = FileNotFoundError(2, "No such file or directory: '/workspace/src'")
    out = run_worker([Chunk("content", "looking around")], boom=boom)
    from coordination.devharness_worker import WorkerExecutionError
    assert isinstance(out["error"], WorkerExecutionError)
    assert out["error"].failure_class == "workspace_structure"
    errors = [ev for ev in out["events"] if ev.get("event_type") == "error"]
    assert errors, out["events"]
    assert errors[0]["worker_id"] == "w-42"
    assert "No such file or directory" in errors[0]["content"]


def test_a_worker_without_a_pioneer_is_still_attributable():
    out = run_worker([Chunk("content", "thinking out loud")], pioneer=None)
    assert all(ev.get("worker_id") == "w-42" for ev in out["events"])
    assert all("pioneer_name" not in ev for ev in out["events"])


def test_an_unnamed_worker_still_publishes_its_started_line():
    out = run_worker([], worker_id="")
    assert all("worker_id" not in ev for ev in out["events"])
    assert out["events"][0]["content"].startswith("Started [coder]")


def test_a_worker_without_tools_still_streams_its_user_facing_response():
    prose = [Chunk("content", "word " * 60) for _ in range(3)]
    out = run_worker(prose)
    progress = [ev for ev in out["events"] if ev.get("event_type") == "progress"]
    assert [ev["content"] for ev in progress] == ["word " * 60] * 3
    assert out["observed"] == [1, 2, 3], out["observed"]
    assert out["summary"] == ("word " * 180).strip()


def test_streamed_text_is_not_duplicated_and_published_thinking_stays_separate():
    visible = "I am checking the repository evidence now. " * 5
    out = run_worker([
        Chunk("generation_delta", data={"channel": "thinking", "text": "private internal reasoning"}),
        Chunk("generation_delta", data={"channel": "text", "text": visible}),
        Chunk("content", visible),
    ])
    progress = [ev for ev in out["events"] if ev.get("event_type") == "progress"]
    assert "".join(ev["content"] for ev in progress) == visible
    assert all(ev["worker_id"] == "w-42" and ev["pioneer_name"] == "Knuth" for ev in progress)
    thinking = [ev for ev in out["events"] if ev["type"] == "generation_delta"]
    assert len(thinking) == 1
    assert thinking[0]["channel"] == "thinking"
    assert thinking[0]["text"] == "private internal reasoning"
    assert thinking[0]["worker_id"] == "w-42"
