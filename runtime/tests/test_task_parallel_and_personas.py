"""Concurrent Task calls, per-worker personas, plan progress and the "Finished:" summary."""
import asyncio
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from coordination.pioneers import WORKER_PIONEERS, claim_pioneer
from dev_harness.base import ProviderResult
from dev_harness.history import History, ToolCall
from dev_harness.loop import DevHarness, _match_todo
from dev_harness.report_summary import report_summary


# --- 2.2 personas -----------------------------------------------------------

def test_concurrent_workers_of_a_role_get_distinct_personas_and_wrap():
    pool = WORKER_PIONEERS["researcher"]
    claims = [claim_pioneer("researcher") for _ in range(len(pool) + 1)]
    names = [persona["name"] for persona, _ in claims]
    assert names[0] == pool[0]["name"]  # the first worker keeps the role's default persona
    assert len(set(names[:len(pool)])) == len(pool)
    assert names[-1] == pool[0]["name"]  # wraps around once the pool runs out
    for _, release in claims:
        release()
    persona, release = claim_pioneer("researcher")
    assert persona["name"] == pool[0]["name"] and persona["role"] == "researcher"
    release()


def test_named_persona_and_unknown_role_are_untouched():
    persona, release = claim_pioneer("Shannon")
    assert persona["name"] == "Shannon"
    release()
    assert claim_pioneer("no-such-role")[0] is None


# --- 2.3 / 2.4 loop ---------------------------------------------------------

def task(call_id, description="Work", prompt=""):
    return ToolCall(call_id, "Task", {"description": description, "prompt": prompt})


class Router:
    def __init__(self, first_calls):
        self.first_calls = first_calls
        self.turn = 0

    def complete(self, history, tools, state):
        self.turn += 1
        if self.turn == 1:
            return ProviderResult(tool_calls=self.first_calls), []
        return ProviderResult(text="All done."), []


def run_loop(router, execute, **kwargs):
    async def go():
        history = History()
        history.add_user("Do the work")
        return [c async for c in DevHarness(max_iterations=4).run(history, [], execute, router, **kwargs)]
    return asyncio.run(go())


def test_task_calls_in_one_turn_overlap_and_keep_call_order():
    running = peak = 0
    started = time.monotonic()

    async def execute(call_id, name, args):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.3 if call_id == "a" else 0.1)  # the first finishes last
        running -= 1
        return f"result {call_id}"

    chunks = run_loop(Router([task(c) for c in "abcd"]), execute)
    elapsed = time.monotonic() - started
    assert peak == 3  # bounded at three at a time
    assert elapsed < 0.3 + 0.1 + 0.2  # sequential would take 0.6s
    results = [c.tool_call_id for c in chunks if c.type == "tool_result"]
    assert results == ["a", "b", "c", "d"]


def test_parallel_tasks_still_ask_for_approval_in_order_and_denied_ones_do_not_run():
    ran = []

    class Approval:
        def needs(self, name): return True
        async def wait(self, call_id, name, args): return "denied" if call_id == "b" else "approved"

    async def execute(call_id, name, args):
        ran.append(call_id)
        await asyncio.sleep(0.05)
        return f"result {call_id}"

    chunks = run_loop(Router([task("a"), task("b"), task("c")]), execute, approval=Approval())
    asked = [c.tool_call_id for c in chunks if c.type == "tool_approval_needed"]
    assert asked == ["a", "b", "c"]
    assert sorted(ran) == ["a", "c"]
    assert [c.tool_call_id for c in chunks if c.type == "tool_result"] == ["b", "a", "c"] or \
        [c.tool_call_id for c in chunks if c.type == "tool_result"] == ["a", "b", "c"]


def test_other_tools_stay_sequential():
    running = peak = 0

    async def execute(call_id, name, args):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.05)
        running -= 1
        return "ok " + call_id

    calls = [ToolCall(c, "read_file", {"path": c}) for c in "abc"]
    run_loop(Router(calls), execute)
    assert peak == 1


class Script:
    """Router that plays a fixed list of results, then keeps answering."""
    def __init__(self, *results):
        self.results = list(results)

    def complete(self, history, tools, state):
        result = self.results.pop(0) if self.results else ProviderResult(text="All done.")
        return result, []


def test_matching_plan_item_moves_with_its_task():
    from dev_harness.history import StreamChunk
    todos = [
        {"content": "Audit the settings panel layout", "status": "pending"},
        {"content": "Write the release notes", "status": "completed"},
    ]
    assert _match_todo(todos, {"description": "Audit settings panel", "prompt": "Review the layout of the settings panel"}) == 0
    assert _match_todo(todos, {"description": "Unrelated gardening"}) is None

    async def execute(call_id, name, args):
        if name == "TodoWrite":
            return "ok", [StreamChunk(type="todo", content="", data={"todos": todos})]
        return "Task result with details"

    router = Script(ProviderResult(tool_calls=[ToolCall("plan", "TodoWrite", {})]),
                    ProviderResult(tool_calls=[task("t1", "Audit settings panel", "Review the layout of the settings panel")]))
    chunks = run_loop(router, execute)
    plans = [[i["status"] for i in c.data["todos"]] for c in chunks if c.type == "todo"]
    assert plans[0] == ["pending", "completed"]
    assert ["in_progress", "completed"] in plans
    assert plans[-1] == ["completed", "completed"]


def test_unmatched_task_nudges_the_model_to_update_the_plan():
    from dev_harness.history import StreamChunk, UserMessage
    todos = [{"content": "Write the release notes", "status": "pending"}]

    async def execute(call_id, name, args):
        if name == "TodoWrite":
            return "ok", [StreamChunk(type="todo", content="", data={"todos": todos})]
        return "Task result"

    router = Script(ProviderResult(tool_calls=[ToolCall("plan", "TodoWrite", {})]),
                    ProviderResult(tool_calls=[task("t1", "Unrelated gardening")]))
    seen = {}

    async def go():
        history = History()
        history.add_user("Do the work")
        out = [c async for c in DevHarness(max_iterations=8).run(history, [], execute, router)]
        seen["notes"] = [t.content for t in history.turns if isinstance(t, UserMessage)]
        return out

    asyncio.run(go())
    assert any("Update TodoWrite now" in note for note in seen["notes"])


# --- 2.5 summary ------------------------------------------------------------

def test_report_summary_uses_first_meaningful_line_without_markers():
    assert report_summary("[Unverified: the automatic answer check could not run.]\n\n## Audit complete\n\nDetails") == "Audit complete"
    assert report_summary("\n---\n**Found 3 issues** in the panel.") == "Found 3 issues in the panel."
    assert report_summary("x" * 300, 120) == "x" * 120 + "…"
    assert report_summary("") == ""


# --- live sub-agent events from parallel Tasks -------------------------------

def test_parallel_task_subagent_events_reach_the_stream_live_with_worker_ids(monkeypatch):
    """The Pioneers panel binds activity by worker_id: every event a parallel Task worker
    emits must be drained from the event sink while the lead still waits, carrying its own id."""
    import ast
    import logging
    from pathlib import Path
    import dev_harness.loop as loop_module
    import dev_harness.router
    from dev_harness.history import StreamChunk

    source = Path(__file__).resolve().parents[1] / "agents" / "main.py"
    node = next(n for n in ast.parse(source.read_text(encoding="utf-8")).body
                if isinstance(n, ast.AsyncFunctionDef) and n.name == "_run_subagent")
    namespace = {
        "_asyncio": asyncio, "time": time, "logger": logging.getLogger(__name__),
        "_build_dev_providers": lambda *args: (None, []), "DEV_TOOL_DEFINITIONS": [],
        "_MAX_SUBAGENT_ITERS": 3, "_brief": lambda value, limit=120: str(value)[:limit],
    }
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(source), "exec"), namespace)

    class Child:
        def __init__(self, **kwargs): pass
        async def run(self, *args, **kwargs):
            yield StreamChunk(type="generation_delta", data={"channel": "thinking", "text": "hm"})
            yield StreamChunk(type="tool_start", tool_name="read_file", tool_input={"path": "a"}, tool_call_id="t")
            await asyncio.sleep(0.05)
            yield StreamChunk(type="tool_result", tool_name="read_file", content="ok", tool_call_id="t")
            yield StreamChunk(type="content", content="done")

    monkeypatch.setattr(dev_harness.router, "ModelRouter", lambda **kwargs: None)
    lead = loop_module.DevHarness

    async def go():
        sink = asyncio.Queue()

        async def execute(call_id, name, args):
            loop_module.DevHarness = Child  # the child harness, only while the Task runs
            try:
                return await namespace["_run_subagent"]("u", "m", args["description"], "p", "researcher", None,
                                                        event_sink=sink.put_nowait)
            finally:
                loop_module.DevHarness = lead

        history = History()
        history.add_user("go")
        stream = lead(max_iterations=4).run(history, [], execute, Router([task("a", "A"), task("b", "B")])).__aiter__()
        pending, pending_sink, seen = asyncio.ensure_future(stream.__anext__()), asyncio.ensure_future(sink.get()), []
        while True:
            done, _ = await asyncio.wait({pending, pending_sink}, timeout=5, return_when=asyncio.FIRST_COMPLETED)
            assert done, "stream stalled"
            if pending_sink in done:
                seen.append(pending_sink.result())
                pending_sink = asyncio.ensure_future(sink.get())
                continue
            try:
                pending.result()
            except StopAsyncIteration:
                break
            pending = asyncio.ensure_future(stream.__anext__())
        pending_sink.cancel()
        while not sink.empty():
            seen.append(sink.get_nowait())
        return seen

    worker_chunks = [c for c in asyncio.run(go()) if isinstance(c.data, dict) and c.data.get("worker_id")]
    ids = {c.data["worker_id"] for c in worker_chunks}
    assert len(ids) == 2  # two workers, each its own id (and persona)
    for worker_id in ids:
        mine = [c for c in worker_chunks if c.data["worker_id"] == worker_id]
        assert all(c.pioneer_name and c.data["pioneer_name"] == c.pioneer_name for c in mine)
        assert mine[0].event_type == "status" and mine[0].data["status"] == "running"
        assert any(c.event_type == "tool" for c in mine) and any(c.event_type == "tool_result" for c in mine)
        assert mine[-1].data["status"] == "completed"
