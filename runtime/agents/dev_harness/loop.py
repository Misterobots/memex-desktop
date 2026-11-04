"""
loop.py — the DevHarness agentic loop (provider-neutral).

Control flow extracted from github_models_provider.generate_stream_with_tools,
but operating on the neutral History and delegating provider selection +
escalation to a ModelRouter.  Each turn:

    1. router.complete(history, tools, state)  → one assistant turn (blocking
       model call, run off the event loop) + any escalation notices
    2. record the assistant turn on the history
    3. if no tool calls → stream the final text and stop
    4. otherwise execute each tool via `tool_executor` (which owns the approval
       gate), stream tool_start / tool_result, append ToolResults, loop

`tool_executor(call_id, name, args) -> str` is preserved verbatim from the old
dev branch so the existing approval wiring keeps working unchanged.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time
from typing import Awaitable, Callable

from dev_harness.history import History, StreamChunk, ToolResult

logger = logging.getLogger("dev_harness.loop")

_STREAM_CHUNK_SIZE = 80
_SYNTHESIS_LEVELS = {"off": None, "conservative": 3, "balanced": 2, "aggressive": 1}


def _tool_output_failed(output: str) -> bool:
    return bool(re.search(r"\b(error|failed|not found|cannot|could not|timed out|denied)\b", output[:300], re.I))


def _evidence_fingerprint(output: str) -> str:
    normalized = " ".join(output.split())[:4000]
    return hashlib.sha256(normalized.encode("utf-8", errors="replace")).hexdigest()


def _checkpoint_call(call, order_index: int) -> dict:
    """Serialize a tool call with enough metadata for safe recovery routing."""
    from dev_harness.replay_policy import category, replayable

    name = call.name
    kind = category({"name": name})
    if kind == "task":
        side_effect_class = "delegation"
    elif kind == "mcp":
        side_effect_class = "read_only_external" if replayable({"name": name}) else "external"
    elif name in {"write_file", "edit_file", "run_command", "git"}:
        side_effect_class = "workspace_write"
    else:
        side_effect_class = "read_only_workspace"
    return {
        "call_id": call.call_id,
        "name": name,
        "tool_name": name,
        "args": call.args,
        "category": kind,
        "source": kind,
        "side_effect_class": side_effect_class,
        "order_index": order_index,
        "approval_state": "pending",
        "created_at": int(time.time()),
        "replayable": replayable({"name": name}),
    }

ToolExecutor = Callable[[str, str, dict], Awaitable[str]]


class DevHarness:
    def __init__(self, max_iterations: int = 12, synthesis_level: str = "balanced"):
        self.max_iterations = max_iterations
        self.synthesis_level = synthesis_level.strip().lower()
        if self.synthesis_level not in _SYNTHESIS_LEVELS:
            raise ValueError(f"Unknown synthesis level: {synthesis_level}")

    async def run(
        self,
        history: History,
        tools: list[dict],
        tool_executor: ToolExecutor,
        router,
        approval=None,
        gate=None,
        checkpoint=None,
    ):
        """Async generator yielding StreamChunk objects (caller serialises to SSE).

        `approval`, if given, gates mutating tool calls.  It must expose:
            needs(tool_name) -> bool
            async wait(call_id) -> "approved" | "denied" | "timeout"
        The loop *yields* the approval request before awaiting the decision, so
        the client receives the approval card immediately (no deadlock).

        `gate`, if given, is a PermissionGate whose check(tool_name) -> (allowed,
        reason) enforces plan mode (read-only) before approval/execution.

        `tool_executor` returns either a result string, or a (string, [extra
        StreamChunks]) tuple for harness tools that also emit UI events
        (e.g. TodoWrite emits a `todo` event alongside its result).

        `checkpoint`, when supplied, is an async callback receiving
        ``(status, turn, pending_tools, error)``.  A false result is treated
        as a durability failure and stops before the next tool executes.
        """
        from dev_harness.router import HarnessState

        state = HarnessState()
        event_loop = asyncio.get_event_loop()
        force_final_next = False
        stalled_tool_batches = 0
        seen_evidence: set[str] = set()
        empty_completion_retries = 0
        pending_todos = []
        plan_continuations = 0

        for _ in range(self.max_iterations):
            state.turn += 1

            # --- one model turn (blocking call + escalation, off the event loop) ---
            final_turn = force_final_next or state.turn == self.max_iterations
            force_final_next = False
            model_history = history
            if final_turn:
                model_history = History(system=history.system, turns=list(history.turns))
                model_history.add_user(
                    "This is the final response turn. Do not request tools. Use the "
                    "evidence and tool results already available to give the best "
                    "concise answer, state any remaining uncertainty, and stop."
                )
                yield StreamChunk(type="status", content="Using the reserved turn to synthesize the findings.")
            model_tools = [] if final_turn else tools
            try:
                streaming = getattr(router, "complete_stream", None)
                if streaming:
                    queue = asyncio.Queue()
                    accepting = True
                    def emit(chunk):
                        if not accepting:
                            raise asyncio.CancelledError()
                        event_loop.call_soon_threadsafe(queue.put_nowait, chunk)
                    def complete():
                        try:
                            return streaming(model_history, model_tools, state, emit)
                        finally:
                            if accepting and not event_loop.is_closed():
                                event_loop.call_soon_threadsafe(queue.put_nowait, None)
                    future = event_loop.run_in_executor(None, complete)
                    try:
                        while True:
                            chunk = await queue.get()
                            if chunk is None:
                                break
                            yield chunk
                        result, notices = await future
                    finally:
                        accepting = False
                        # A cancelled consumer must never continue into tool execution.
                        future.cancel()
                else:
                    result, notices = await event_loop.run_in_executor(
                        None, router.complete, model_history, model_tools, state
                    )
            except Exception as e:  # transport/HTTP failure with no escalation path
                logger.error("[dev_harness] model call failed (turn %d): %s", state.turn, e, exc_info=True)
                if checkpoint is not None:
                    await checkpoint("failed", state.turn, [], str(e))
                yield StreamChunk(type="error", content=f"Model call failed: {e}")
                return

            for notice in notices:
                yield notice

            completion = getattr(result, "provider_metadata", {}) or {}
            incomplete = completion.get("stream_complete") is False or completion.get("done_reason") == "length"
            if incomplete:
                if result.text:
                    yield StreamChunk(type="content", content=result.text)
                reason = "output token limit reached" if completion.get("done_reason") == "length" else "provider stream ended without a completion packet"
                if checkpoint is not None:
                    await checkpoint("failed", state.turn, [], reason)
                yield StreamChunk(type="model_metadata", data=completion)
                yield StreamChunk(type="error", content=f"Incomplete model output: {reason}. Partial output is preserved; the task is not complete.")
                return

            if final_turn and result.tool_calls:
                logger.warning("[dev_harness] model requested tools on reserved final turn; suppressing them")
                result.tool_calls = []

            if not result.text.strip() and not result.tool_calls:
                if empty_completion_retries == 0 and state.turn < self.max_iterations:
                    empty_completion_retries += 1
                    history.add_assistant("")
                    history.add_user(
                        "Your previous turn produced internal reasoning but no user-facing answer. "
                        "Now provide a concise answer using the evidence already gathered. "
                        "If the evidence is insufficient, say what is missing. Do not call tools."
                    )
                    force_final_next = True
                    yield StreamChunk(type="status", content="No answer text arrived; retrying once with the gathered evidence.")
                    continue
                yield StreamChunk(type="error", content="The model completed without producing an answer. Please retry the request.")
                return

            metadata = getattr(result, "provider_metadata", {}) or {}
            if metadata:
                yield StreamChunk(type="model_metadata", data=metadata)

            # Record the assistant turn (text + any tool calls) on the neutral history.
            history.add_assistant(result.text, result.tool_calls)


            pending_tools = [
                _checkpoint_call(call, index)
                for index, call in enumerate(result.tool_calls)
            ]
            continue_plan = bool(pending_todos) and not result.tool_calls and not final_turn and plan_continuations < 2
            checkpoint_status = "awaiting_tools" if pending_tools else "running" if continue_plan else "needs_input" if pending_todos else "completed"
            if checkpoint is not None and not await checkpoint(
                checkpoint_status, state.turn, pending_tools, ""
            ):
                yield StreamChunk(
                    type="error",
                    content="Durable checkpoint unavailable; no tool was executed.",
                )
                return

            # Stream any assistant prose (preamble before tools, or the final answer).
            if result.text:
                for i in range(0, len(result.text), _STREAM_CHUNK_SIZE):
                    yield StreamChunk(type="content", content=result.text[i : i + _STREAM_CHUNK_SIZE])

            if not result.tool_calls:
                if continue_plan:
                    plan_continuations += 1
                    history.add_user("The task plan still contains unfinished items: " + "; ".join(pending_todos)
                        + ". Continue the authorized work with tools and update TodoWrite as work completes. If blocked or awaiting a user decision, explain the blocker explicitly.")
                    yield StreamChunk(type="status", content="Continuing unfinished task-plan items.")
                    continue
                if pending_todos:
                    yield StreamChunk(type="status", content="This response leaves unfinished task-plan items.", data={"type": "task_incomplete", "pending": pending_todos})
                return

            # --- execute tool calls ---
            tool_results: list[ToolResult] = []
            batch_added_evidence = False
            batch_only_failures = True
            for call_index, call in enumerate(result.tool_calls):
                if checkpoint is not None and not await checkpoint(
                    "recovery_required",
                    state.turn,
                    pending_tools[call_index:],
                    "Tool execution may have started; explicit replay approval is required.",
                ):
                    yield StreamChunk(
                        type="error",
                        content="Durable checkpoint unavailable; tool execution stopped.",
                    )
                    return
                yield StreamChunk(
                    type="tool_start",
                    content=f"Using tool: {call.name}",
                    tool_name=call.name,
                    tool_input=call.args,
                    tool_call_id=call.call_id,
                )

                # Permission gate (e.g. plan mode blocks mutating tools).
                if gate is not None:
                    allowed, reason = gate.check(call.name)
                    if not allowed:
                        yield StreamChunk(
                            type="tool_result", content=reason,
                            tool_name=call.name, tool_call_id=call.call_id,
                        )
                        tool_results.append(
                            ToolResult(call_id=call.call_id, name=call.name, output=reason, is_error=True)
                        )
                        continue

                # Approval gate: yield the request FIRST (so the client shows the
                # approve/deny card), THEN await the decision.  Never block before
                # yielding, or the event can't reach the client.
                if approval is not None and approval.needs(call.name):
                    prepare = getattr(approval, "prepare", None)
                    if prepare is not None:
                        prepare(call.call_id, call.name, call.args)
                    yield StreamChunk(
                        type="tool_approval_needed",
                        content=f"Approval required: {call.name}",
                        tool_name=call.name,
                        tool_input=call.args,
                        tool_call_id=call.call_id,
                    )
                    decision = await approval.wait(call.call_id, call.name, call.args)
                    if decision != "approved":
                        denied = (
                            f"Tool {call.name!r} approval timed out — skipped."
                            if decision == "timeout"
                            else f"Tool {call.name!r} was denied by the user."
                        )
                        yield StreamChunk(
                            type="tool_result",
                            content=denied,
                            tool_name=call.name,
                            tool_call_id=call.call_id,
                        )
                        tool_results.append(
                            ToolResult(call_id=call.call_id, name=call.name, output=denied, is_error=True)
                        )
                        continue

                # tool_executor returns a str, or (str, [extra StreamChunks]) for
                # harness tools that also emit UI events (e.g. TodoWrite -> todo).
                raw = await tool_executor(call.call_id, call.name, call.args)
                if isinstance(raw, tuple):
                    output, extra_chunks = raw
                else:
                    output, extra_chunks = raw, ()
                for ec in extra_chunks:
                    if ec.type == "todo" and isinstance(ec.data, dict):
                        pending_todos = [str(item.get("content", "")) for item in ec.data.get("todos", []) if isinstance(item, dict) and item.get("status") != "completed"]
                    yield ec
                yield StreamChunk(
                    type="tool_result",
                    content=output,
                    tool_name=call.name,
                    tool_call_id=call.call_id,
                )
                tool_results.append(
                    ToolResult(call_id=call.call_id, name=call.name, output=output,
                               is_error=_tool_output_failed(output))
                )
                failed = _tool_output_failed(output)
                batch_only_failures = batch_only_failures and failed
                if not failed and call.name not in {"TodoWrite", "todo_write"}:
                    fingerprint = _evidence_fingerprint(output)
                    if fingerprint not in seen_evidence:
                        seen_evidence.add(fingerprint)
                        batch_added_evidence = True

            history.add_tool_results(tool_results)
            no_progress = batch_only_failures or not batch_added_evidence
            stalled_tool_batches = stalled_tool_batches + 1 if no_progress else 0
            threshold = _SYNTHESIS_LEVELS[self.synthesis_level]
            if threshold is not None and stalled_tool_batches >= threshold and state.turn < self.max_iterations:
                force_final_next = True
                yield StreamChunk(
                    type="synthesis_triggered",
                    content="Recent tool calls added no new evidence; synthesizing the findings next.",
                    data={"level": self.synthesis_level, "reason": "diminishing_returns", "stalled_batches": stalled_tool_batches},
                )
            if checkpoint is not None and not await checkpoint("running", state.turn, [], ""):
                yield StreamChunk(
                    type="error",
                    content="Durable checkpoint unavailable after tool execution.",
                )
                return

        # iteration budget exhausted
        yield StreamChunk(
            type="error",
            content=f"Agentic loop exceeded {self.max_iterations} iterations — stopping.",
        )
        if checkpoint is not None:
            await checkpoint(
                "failed", self.max_iterations, [],
                "Agentic loop iteration budget exhausted.",
            )
