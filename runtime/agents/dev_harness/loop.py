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
import os
import re
import time
from typing import Awaitable, Callable

from dev_harness.history import History, StreamChunk, ToolResult, UserMessage, AssistantMessage
from dev_harness.tracing import trace_code_run

logger = logging.getLogger("dev_harness.loop")

_STREAM_CHUNK_SIZE = 80

# Messages the harness adds to the conversation. They travel with the user role (the
# providers have no other mid-conversation slot), so each is labelled: the model must
# never mistake an automated review or reminder for the user, whose explicit
# instructions outrank them.
_REVIEW_NOTE = ("[Automated progress review from Memex's verifier, not from the user. "
                "The user's explicit instructions take priority; change tactics only within their plan.]\n")
_REMINDER_NOTE = "[Automated reminder from Memex, not from the user.]\n"

_SYNTHESIS_LEVELS = {"off": None, "conservative": 3, "balanced": 2, "aggressive": 1}


# How often the loop may answer for the user within one run. Each continuation is still
# scored by the per-turn reward, so a run that is going nowhere meets the stuck lever.
_MAX_PLAN_CONTINUATIONS = 5
_MAX_OFFER_CONTINUATIONS = 4
_MAX_PARALLEL_TASKS = 3
_MAX_LENGTH_CONTINUATIONS = int(os.getenv('MEMEX_DEV_HARNESS_MAX_LENGTH_CONTINUATIONS', '10'))
_OFFER = re.compile(
    r"(would you like (me )?to|do you want me to|shall i|should i (go ahead|proceed|continue|start)|"
    r"want me to|let me know if you('d| would) like|if you('d| would) like, i can|i can (also )?(help|proceed|start) .{0,60}if you)",
    re.IGNORECASE,
)


def _ends_with_offer(text: str) -> bool:
    """True when the reply closes by offering to do more instead of doing it."""
    tail = (text or "").strip()[-400:]
    return bool(tail) and bool(_OFFER.search(tail))


async def _run_limited(slots, tool_executor, call):
    """Run one tool call once a parallel slot is free."""
    async with slots:
        return await tool_executor(call.call_id, call.name, call.args)


async def _timed_call(tool_executor, call, turn, trace_id):
    started = time.monotonic()
    raw = await tool_executor(call.call_id, call.name, call.args)
    logger.info("[dev_tool] trace=%s turn=%d call=%s tool=%s elapsed_ms=%d",
                trace_id, turn, call.call_id, call.name, round((time.monotonic() - started) * 1000))
    return raw


def _match_todo(items: list[dict], args) -> int | None:
    """Index of the unfinished plan item a Task call most likely covers, if any."""
    args = args if isinstance(args, dict) else {}
    text = f"{args.get('description', '')} {str(args.get('prompt', ''))[:600]}"
    words = lambda value: {w for w in re.findall(r"[a-z0-9]{4,}", str(value).lower())}
    wanted = words(text)
    best, best_score = None, 0.0
    for index, item in enumerate(items):
        if item.get("status") == "completed":
            continue
        own = words(item.get("content", ""))
        shared = len(own & wanted)
        if not own or shared < min(2, len(own)):
            continue
        score = shared / len(own)
        if score >= 0.4 and score > best_score:
            best, best_score = index, score
    return best


def _tool_output_failed(output: str, tool_name: str = "") -> bool:
    """True when a tool output represents an execution/tool failure rather than
    normal source code or stdout that happens to mention words like 'error'."""
    head = (output or "")[:400]
    if not head.strip():
        return False
    if re.search(
        r"^\s*(?:🔒\s*SECURITY BLOCK:|Error(?: reading| writing| editing| listing| running|:)|"
        r"Refused:|Sandbox error:|Tool execution error:|Missing required argument|"
        r"Unknown (?:tool|MCP tool):|MCP tool error:|Subagent [^\n]*failed:|"
        r"\[(?:git )?exit (?!0\])\d+\]|Traceback \(most recent call last\):)",
        head,
        re.IGNORECASE,
    ):
        return True
    if tool_name in {"read_file", "write_file", "edit_file", "list_directory", "glob", "grep", "run_command", "git"}:
        return False
    return bool(re.search(r"^\s*(?:error|failed|not found|cannot|could not|timed out|denied)\b", head, re.I))


def _evidence_fingerprint(output: str) -> str:
    normalized = " ".join(output.split())[:4000]
    return hashlib.sha256(normalized.encode("utf-8", errors="replace")).hexdigest()


def _evidence_facts(output: str) -> set[str]:
    """Compare substantive observed values rather than changing report headings."""
    facts = set()
    for line in output.splitlines():
        line = " ".join(line.split()).strip()
        if len(line) < 3 or line.endswith(":") or re.fullmatch(r"\[exit(?: code:)? 0\].*", line):
            continue
        # Binary dumps are often relabelled between attempts; their unchanged
        # bytes remain the same observation, regardless of a new print heading.
        value = line.split(":", 1)[-1].strip()
        if re.fullmatch(r"(?:[0-9a-fA-F]{2}[ ]*){8,}", value):
            line = value.replace(" ", "").lower()
        facts.add(_evidence_fingerprint(line))
    return facts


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
    def __init__(self, max_iterations: int = 12, synthesis_level: str = "balanced",
                 compact_at_tokens: int | None = None, refocus: bool = True,
                 refocus_at_tokens: int | None = None, review: bool = True):
        from dev_harness.compaction import compact_at_tokens as _compact_at, refocus_at_tokens as _refocus_at
        self.max_iterations = max_iterations
        # False for a formatting-only follow-up (a worker's missing return block): the
        # process verifier would judge that reply against the whole task, find no
        # evidence in the fresh run, and send the worker back to redo its research.
        self.review = bool(review)
        self.compact_at_tokens = _compact_at(compact_at_tokens)
        # Plan E2: per-AgentSpec (context.refocus / context.refocus_at_tokens).
        self.refocus = bool(refocus)
        self.refocus_at_tokens = _refocus_at(refocus_at_tokens)
        self.synthesis_level = synthesis_level.strip().lower()
        if self.synthesis_level not in _SYNTHESIS_LEVELS:
            raise ValueError(f"Unknown synthesis level: {synthesis_level}")

    @trace_code_run
    async def run(
        self,
        history: History,
        tools: list[dict],
        tool_executor: ToolExecutor,
        router,
        approval=None,
        gate=None,
        checkpoint=None,
        steering=None,
        trace_id="",
        required_pioneers=0,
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
        from dev_harness.progress import ProgressTracker, TurnSignals, verify_final

        state = HarnessState()
        event_loop = asyncio.get_running_loop() if hasattr(asyncio, 'get_running_loop') else asyncio.get_event_loop()
        force_final_next = False
        stalled_tool_batches = 0
        seen_evidence: set[str] = set()
        empty_completion_retries = 0
        pending_todos = []
        plan_continuations = 0
        offer_continuations = 0
        consecutive_length_continuations = 0
        # Reinforcement: a reward per turn, the stuck lever it drives, and one
        # verifier/corrector round on the final answer (dev_harness/progress.py).
        tracker = ProgressTracker()
        stuck_report = None
        corrected = False
        todos_done = 0
        task_text = next((t.content for t in reversed(history.turns) if isinstance(t, UserMessage)), "")
        objective = next((t.content for t in history.turns if isinstance(t, UserMessage)), task_text)
        objective = objective.rsplit("[Current request]\n", 1)[-1]
        task_text = task_text.rsplit("[Current request]\n", 1)[-1]
        process_evidence = []
        process_corrections = 0
        completed_pioneers = 0
        delegation_reminders = 0
        review = getattr(router, "review_progress", None) if self.review else None

        todo_items: list[dict] = []
        todo_note_due = False
        task_todo: dict[str, int] = {}

        def _advance_plan_for_task(call, finished):
            """Move the plan item a Task covers to in-progress (start) or completed (finish)."""
            nonlocal pending_todos, todos_done, todo_note_due
            if not todo_items:
                if finished and pending_todos:
                    todo_note_due = True
                return []
            index = task_todo.get(call.call_id)
            if index is None and not finished:
                index = _match_todo(todo_items, call.args)
                if index is not None:
                    task_todo[call.call_id] = index
            if index is None or index >= len(todo_items):
                if finished and pending_todos:
                    todo_note_due = True
                return []
            item = todo_items[index]
            target = "completed" if finished else "in_progress"
            if item.get("status") in (target, "completed"):
                return []
            item["status"] = target
            pending_todos = [str(i.get("content", "")) for i in todo_items if i.get("status") != "completed"]
            done_now = sum(1 for i in todo_items if i.get("status") == "completed")
            signals.todos_completed += max(0, done_now - todos_done)
            todos_done = done_now
            return [StreamChunk(type="todo", content="", data={"todos": [dict(i) for i in todo_items]})]

        async def finish_call(call, raw):
            """Record one finished tool call: its UI events, result, evidence and plan progress."""
            nonlocal pending_todos, todos_done, completed_pioneers, delegation_reminders
            nonlocal batch_added_evidence, batch_only_failures, todo_items
            if isinstance(raw, tuple):
                output, extra_chunks = raw
            else:
                output, extra_chunks = raw, ()
            for ec in extra_chunks:
                if ec.type == "todo" and isinstance(ec.data, dict):
                    items = [item for item in ec.data.get("todos", []) if isinstance(item, dict)]
                    todo_items = [dict(item) for item in items]
                    pending_todos = [str(item.get("content", "")) for item in items if item.get("status") != "completed"]
                    done_now = sum(1 for item in items if item.get("status") == "completed")
                    signals.todos_completed += max(0, done_now - todos_done)
                    todos_done = done_now
                if ec.type == "file_change":
                    signals.files_changed += 1
                yield ec
            yield StreamChunk(
                type="tool_result",
                content=output,
                tool_name=call.name,
                tool_call_id=call.call_id,
            )
            tool_results.append(
                ToolResult(call_id=call.call_id, name=call.name, output=output,
                           is_error=_tool_output_failed(output, call.name))
            )
            failed = _tool_output_failed(output, call.name)
            if call.name == "Task" and not failed:
                completed_pioneers += 1
                delegation_reminders = 0
                for chunk in _advance_plan_for_task(call, True):
                    yield chunk
            batch_only_failures = batch_only_failures and failed
            planning_call = call.name in {"TodoWrite", "todo_write"}
            if not planning_call and tracker.repeated(call.name, call.args):
                signals.repeated_calls += 1
            if failed and not planning_call:
                signals.failures.append((call.name, output))
            if not failed and not planning_call:
                facts = _evidence_facts(output)
                if facts - seen_evidence:
                    seen_evidence.update(facts)
                    batch_added_evidence = True
                    signals.new_evidence += 1



        async def process_review(answer=""):
            started = time.monotonic()
            try:
                verdict = await asyncio.wait_for(event_loop.run_in_executor(
                    None, review, objective, task_text, list(process_evidence), answer), timeout=60)
                logger.info("[dev_verifier] trace=%s turn=%d decision=%s elapsed_ms=%d evidence=%s",
                            trace_id, state.turn, verdict.decision, round((time.monotonic() - started) * 1000), verdict.evidence_ids)
                return verdict, None
            except Exception as error:
                logger.warning("[dev_verifier] trace=%s turn=%d unavailable=%s reason=%s", trace_id, state.turn,
                               type(error).__name__, str(error)[:300])
                return None, "Process verifier unavailable (" + type(error).__name__ + "); no acceptance judgment was recorded."

        from dev_harness.compaction import (
            KEEP_TURNS, MAX_COMPACTIONS, compact, estimate_tokens, fallback_note, map_request,
            parse_restore_map, render_restore_map, refocus_text,
        )
        compactions = 0
        refocused_threshold = flat_refocus_used = verifier_refocus_used = False

        def _refocus_chunk(trigger: str) -> StreamChunk:
            return StreamChunk(type="status", content=f"Refocus questions sent ({trigger.replace('_', ' ')}).",
                               data={"type": "refocus", "trigger": trigger})

        def _review_message(judgment) -> str:
            """The verifier's correction; on its first one, with the refocus questions in the same message."""
            nonlocal verifier_refocus_used
            text = _REVIEW_NOTE + "Assessment: " + judgment.reason + "\nSuggested next step: " + judgment.next_action
            if self.refocus and not verifier_refocus_used:
                verifier_refocus_used = True
                text += "\n\n" + refocus_text()
            return text
        for _ in range(self.max_iterations):
            state.turn += 1
            turn_started = time.monotonic()

            # --- steering: what the user sent while the last turn ran ---
            steer = steering() if steering else []
            if steer:
                from dev_harness.steering import as_user_turn
                history.add_user(as_user_turn(steer))
                task_text = as_user_turn(steer)
                tracker.rearm()
                force_final_next = False
                for msg in steer:
                    yield StreamChunk(type="status", data={"type": "steer", "content": f"Steering received: {msg}"}, content=f"Steering received: {msg}")

            # --- restore-map compaction (plan E1): past the threshold, map -> compact -> re-inject ---
            if compactions < MAX_COMPACTIONS and estimate_tokens(history) > self.compact_at_tokens:
                compactions += 1
                before = estimate_tokens(history)
                fields = None
                try:
                    map_history = History(system=history.system, turns=list(history.turns))
                    map_history.add_user(map_request())
                    map_result, _ = await event_loop.run_in_executor(None, router.complete, map_history, [], state)
                    fields = parse_restore_map(getattr(map_result, "text", "") or "")
                except Exception as map_error:
                    logger.warning("[dev_harness] restore map request failed: %s", map_error)
                if fields:
                    compacted = compact(history, render_restore_map(fields))
                else:
                    dropped = max(len(history.turns) - KEEP_TURNS - 1, 0)
                    compacted = compact(history, fallback_note(dropped))
                history.turns[:] = compacted.turns
                after = estimate_tokens(history)
                note = (f"Context compacted with a restore map ({before} -> {after} tokens)." if fields else
                        f"Context compacted WITHOUT a restore map: the map was missing or invalid ({before} -> {after} tokens).")
                yield StreamChunk(type="status", content=note, data={
                    "type": "compaction", "restore_map": bool(fields), "flagged": not fields,
                    "before_tokens": before, "after_tokens": after})
                if self.refocus:
                    history.add_user(_REMINDER_NOTE + refocus_text())
                    yield _refocus_chunk("compaction")
            elif self.refocus and not refocused_threshold and estimate_tokens(history) > self.refocus_at_tokens:
                refocused_threshold = True
                history.add_user(_REMINDER_NOTE + refocus_text())
                yield _refocus_chunk("token_threshold")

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
            logger.info("[dev_turn] trace=%s turn=%d model=%s provider=%s elapsed_ms=%d text_chars=%d tool_calls=%d finish=%s stream_complete=%s",
                        trace_id, state.turn, completion.get("actual_model", "unknown"), completion.get("provider", "unknown"),
                        round((time.monotonic() - turn_started) * 1000), len(result.text or ""), len(result.tool_calls),
                        completion.get("done_reason"), completion.get("stream_complete"))
            incomplete = completion.get("stream_complete") is False or completion.get("done_reason") == "length"
            if incomplete:
                if not streaming and result.text:
                    for i in range(0, len(result.text), _STREAM_CHUNK_SIZE):
                        yield StreamChunk(type="content", content=result.text[i : i + _STREAM_CHUNK_SIZE])
                has_output = bool(
                    (result.text or "").strip()
                    or str(completion.get("reasoning_text") or "").strip()
                    or completion.get("partial_tool_calls")
                    or result.tool_calls
                )
                if (
                    completion.get("done_reason") == "length"
                    and has_output
                    and consecutive_length_continuations < _MAX_LENGTH_CONTINUATIONS
                    and state.turn < self.max_iterations
                ):
                    consecutive_length_continuations += 1
                    partial_note = result.text or ""
                    reasoning_tail = str(completion.get("reasoning_text") or "").strip()[-1500:]
                    if not partial_note and reasoning_tail:
                        partial_note = f"[Internal reasoning before output limit]\n{reasoning_tail}"
                    history.add_assistant(partial_note)
                    history.add_user(
                        "Your previous turn reached the per-turn output token limit before completing. "
                        "Keep internal reasoning concise, execute the next required tool call or continue "
                        "your response directly from where you left off without repeating earlier sections."
                    )
                    if checkpoint is not None:
                        await checkpoint("running", state.turn, [], "")
                    yield StreamChunk(
                        type="status",
                        content="Turn reached output token limit — continuing automatically.",
                    )
                    continue
                reason = "output token limit reached" if completion.get("done_reason") == "length" else "provider stream ended without a completion packet"
                if checkpoint is not None:
                    await checkpoint("failed", state.turn, [], reason)
                yield StreamChunk(type="model_metadata", data=completion)
                yield StreamChunk(type="error", content=f"Incomplete model output: {reason}. Partial output is preserved; the task is not complete.")
                return

            consecutive_length_continuations = 0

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
            continue_plan = bool(pending_todos) and not result.tool_calls and not final_turn and plan_continuations < _MAX_PLAN_CONTINUATIONS
            checkpoint_status = "awaiting_tools" if pending_tools else "running"
            if checkpoint is not None and not await checkpoint(
                checkpoint_status, state.turn, pending_tools, ""
            ):
                yield StreamChunk(
                    type="error",
                    content="Durable checkpoint unavailable; no tool was executed.",
                )
                return

            # Stream any assistant prose (preamble before tools, or the final answer).
            if result.text and result.tool_calls:
                for i in range(0, len(result.text), _STREAM_CHUNK_SIZE):
                    yield StreamChunk(type="content", content=result.text[i : i + _STREAM_CHUNK_SIZE])

            if not result.tool_calls:
                if completed_pioneers < required_pioneers:
                    yield StreamChunk(type="status", content="Delegation is required before final acceptance.", data={"type": "generation_rejected"})
                    if final_turn or delegation_reminders >= 1:
                        reason = f"Delegation contract unmet: {completed_pioneers}/{required_pioneers} Pioneer tasks completed."
                        if checkpoint is not None:
                            await checkpoint("failed", state.turn, [], reason)
                        yield StreamChunk(type="error", content=reason)
                        return
                    history.add_user(f"This coordinator assignment requires actual Task delegation. Completed Pioneer tasks: {completed_pioneers}/{required_pioneers}. Call Task with a focused scope, persona, framework, file ownership and evidence requirements before giving a final answer. If delegation is blocked, report the actual tool failure.")
                    delegation_reminders += 1
                    yield StreamChunk(type="status", content="Coordinator is required to complete Pioneer delegation before final acceptance.")
                    continue
                if stuck_report is not None:
                    if checkpoint is not None:
                        await checkpoint("needs_input", state.turn, [], "Progress stalled")
                    if result.text:
                        yield StreamChunk(type="content", content=result.text)
                    yield _stuck_card(stuck_report, pending_todos)
                    return
                if (self.synthesis_level != "off"
                        and result.text.strip()):
                    verdict = verify_final(task_text, result.text)
                    if re.search(r"\b(looping|repeating|repeat|already tried|already told)\b", task_text, re.I):
                        from difflib import SequenceMatcher
                        prior = next((t.content for t in reversed(history.turns[:-1]) if isinstance(t, AssistantMessage) and t.content.strip()), "")
                        normalize = lambda value: " ".join(re.findall(r"\w+", value.casefold()))
                        if len(result.text) >= 160 and prior and SequenceMatcher(None, normalize(prior), normalize(result.text)).ratio() >= 0.8:
                            verdict = {"passed": False, "score": 0, "reason": "The answer repeats advice the user rejected. Inspect new evidence or explain the concrete blocker."}
                    yield StreamChunk(type="reward", content="", data={"type": "reward", "stage": "verifier", "turn": state.turn, **verdict})
                    if not verdict["passed"]:
                        yield StreamChunk(type="status", content="Draft did not pass verification.", data={"type": "generation_rejected"})
                        if corrected or final_turn:
                            if checkpoint is not None:
                                await checkpoint("failed", state.turn, [], verdict["reason"])
                            yield StreamChunk(type="error", content="Answer verification failed: " + verdict["reason"])
                            return
                        corrected = True
                        history.add_user(_REMINDER_NOTE + "A check of your answer found a problem: " + verdict["reason"]
                                         + ". Correct the answer: fix what the check found and give the complete answer again.")
                        yield StreamChunk(type="status", content="Checking the answer found a problem; correcting it.")
                        continue
                if continue_plan:
                    plan_continuations += 1
                    history.add_user(_REMINDER_NOTE + "Your task plan still has unfinished items: " + "; ".join(pending_todos)
                        + ". Continue them and update TodoWrite as work completes. Where the user assigned an item to a "
                        "worker or subagent, delegate it with Task rather than doing it yourself. If blocked or awaiting "
                        "a user decision, explain the blocker explicitly.")
                    yield StreamChunk(type="status", content="Continuing unfinished task-plan items.")
                    continue
                semantic_blocked = False
                unverified = False
                if review:
                    yield StreamChunk(type="status", content="Verifier is checking the answer against the recorded evidence.")
                    judgment, error = await process_review(result.text)
                    if error:
                        # Keep the work, never certify it: the answer is delivered marked
                        # unverified (a subagent's parent sees the same marker) instead of
                        # being discarded because the judge could not answer.
                        unverified = True
                        yield StreamChunk(type="status", content="The answer check could not run; the answer is unverified.",
                                          data={"type": "process_verdict", "stage": "final", "decision": "unverified"})
                if review and not unverified:
                    yield StreamChunk(type="status", content=judgment.reason, data={"type": "process_verdict", "stage": "final", "decision": judgment.decision, "evidence_ids": judgment.evidence_ids})
                    semantic_blocked = judgment.decision == "blocked"
                    if judgment.decision == "correct":
                        yield StreamChunk(type="status", content="Draft requires correction.", data={"type": "generation_rejected"})
                        if corrected or final_turn:
                            if checkpoint is not None:
                                await checkpoint("failed", state.turn, [], judgment.reason)
                            yield StreamChunk(type="error", content="Verifier could not accept the corrected answer: " + judgment.reason)
                            return
                        corrected = True
                        history.add_user(_review_message(judgment))
                        continue
                # An offer ("Would you like me to…?") is not a finished task: the model is
                # handing back a turn it could take itself, which is why the user kept
                # having to type "continue". Take it, within the reward and the ceiling;
                # a real decision (a choice of approach, missing information) still ends
                # the turn because it is not phrased as an offer.
                if (not final_turn and offer_continuations < _MAX_OFFER_CONTINUATIONS
                        and state.turn < self.max_iterations and _ends_with_offer(result.text)):
                    offer_continuations += 1
                    history.add_user(
                        "Yes, go ahead. Keep working on the original request with the most useful next step, "
                        "without asking first. Stop to ask only when a decision is genuinely mine: a choice "
                        "between approaches, something risky or irreversible, or information you can't find.")
                    yield StreamChunk(type="status", content="Continuing without waiting for a reply.")
                    continue
                if checkpoint is not None and not await checkpoint("needs_input" if pending_todos or semantic_blocked else "completed", state.turn, [], ""):
                    yield StreamChunk(type="error", content="Durable checkpoint unavailable; final answer was not accepted.")
                    return
                final_text = result.text
                if final_text and unverified:
                    final_text = "[Unverified: the automatic answer check could not run.]\n\n" + final_text
                if final_text:
                    for i in range(0, len(final_text), _STREAM_CHUNK_SIZE):
                        yield StreamChunk(type="content", content=final_text[i : i + _STREAM_CHUNK_SIZE])
                if pending_todos:
                    yield StreamChunk(type="status", content="This response leaves unfinished task-plan items.", data={"type": "task_incomplete", "pending": pending_todos})
                return

            # --- execute tool calls ---
            signals = TurnSignals()
            tool_results: list[ToolResult] = []
            batch_added_evidence = False
            batch_only_failures = True
            task_total = sum(1 for c in result.tool_calls if c.name == "Task")
            task_slots = asyncio.Semaphore(_MAX_PARALLEL_TASKS)
            deferred_tasks: list = []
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
                        if call.name == "install_tool":
                            # A rejected install stops the run: confirm it and restate the
                            # request, rather than letting the model look for another way in.
                            from dev_harness.install_guard import rejection_reply
                            reply = rejection_reply(call.args)
                            if decision == "timeout":
                                reply = reply.replace("you rejected installing", "the install request timed out for", 1)
                            history.add_tool_results([ToolResult(call_id=call.call_id, name=call.name, output=denied, is_error=True)])
                            history.add_assistant(reply)
                            if checkpoint is not None:
                                await checkpoint("completed", state.turn, [], "")
                            yield StreamChunk(type="content", content=reply)
                            return
                        tool_results.append(
                            ToolResult(call_id=call.call_id, name=call.name, output=denied, is_error=True)
                        )
                        continue

                # tool_executor returns a str, or (str, [extra StreamChunks]) for
                # harness tools that also emit UI events (e.g. TodoWrite -> todo).
                if call.name == "Task":
                    for chunk in _advance_plan_for_task(call, False):
                        yield chunk
                if call.name == "Task" and task_total > 1:
                    # Several Task calls in one turn run side by side (bounded); their results
                    # are collected in call order once the whole batch has been approved.
                    deferred_tasks.append((call, asyncio.ensure_future(_run_limited(task_slots, tool_executor, call))))
                    continue
                raw = await _timed_call(tool_executor, call, state.turn, trace_id)
                async for chunk in finish_call(call, raw):
                    yield chunk

            try:
                for call, future in deferred_tasks:
                    raw = await future
                    async for chunk in finish_call(call, raw):
                        yield chunk
            finally:
                for _, future in deferred_tasks:
                    if not future.done():
                        future.cancel()
            order = {c.call_id: i for i, c in enumerate(result.tool_calls)}
            tool_results.sort(key=lambda r: order.get(r.call_id, 0))

            history.add_tool_results(tool_results)
            process_evidence.extend({"call_id": item.call_id, "tool": item.name, "failed": item.is_error,
                                     "truncated": len(item.output) > 1800, "original_characters": len(item.output),
                                     "output": item.output if len(item.output) <= 1800 else item.output[:1000] + "\n[Excerpt truncated; full tool result remains in solver history]\n" + item.output[-800:]}
                                    for item in tool_results)
            process_evidence = process_evidence[-8:]
            if todo_note_due and not signals.failures:
                todo_note_due = False
                history.add_user(_REMINDER_NOTE + "A delegated Task finished. Update TodoWrite now: mark the plan item it "
                                 "covered completed and the next one in_progress, then continue.")
            if signals.failures:
                from dev_harness.progress import failure_summary
                history.add_user("The last tool failed: " + failure_summary(signals.failures[-1][1])
                                 + ". Diagnose the cause using relevant evidence before retrying. "
                                   "Do not repeat the failing command with superficial changes. Validate format, offsets and bounds before parsing binary data.")
            # A batch that only updates the plan is neither progress nor a stall: writing
            # TodoWrite used to count toward giving up, so one failed command right after
            # planning ended the run before any of the plan was attempted.
            planning_only = bool(result.tool_calls) and all(
                call.name in {"TodoWrite", "todo_write"} for call in result.tool_calls)
            no_progress = batch_only_failures or not batch_added_evidence
            if not planning_only:
                stalled_tool_batches = stalled_tool_batches + 1 if no_progress else 0
            signals.planning_only = planning_only
            reward = tracker.record(signals)
            # The verifier is the RL loop's judge: the per-turn reward drives the stuck
            # lever, and only a tripped lever asks for a review. It used to also run every
            # sixth turn and inject orders, which steadily replaced the user's plan.
            # Plan E2: a flat reward first gets the refocus questions; the verifier is asked only if it stays flat.
            if self.refocus and not flat_refocus_used and tracker.flat() and state.turn < self.max_iterations:
                flat_refocus_used = True
                history.add_user(_REMINDER_NOTE + refocus_text())
                yield _refocus_chunk("flat_reward")
            if review and tracker.stuck() and state.turn < self.max_iterations:
                yield StreamChunk(type="status", content="Verifier is checking whether the investigation is making progress.")
                judgment, error = await process_review()
                if error:
                    # The judge is advisory: without a verdict the run carries on, it is
                    # not ended. Ending here threw away subagents' minutes of work.
                    yield StreamChunk(type="status", content="Progress review unavailable; continuing without it.",
                                      data={"type": "verifier_unavailable", "stage": "progress"})
                    tracker.rearm()
                else:
                    yield StreamChunk(type="status", content=judgment.reason, data={"type": "process_verdict", "stage": "progress", "decision": judgment.decision, "evidence_ids": judgment.evidence_ids})
                    if judgment.decision in {"correct", "blocked"}:
                        process_corrections += 1
                        history.add_user(_review_message(judgment) if judgment.decision == "correct" else
                                         _REVIEW_NOTE + "Assessment: " + judgment.reason + "\nSuggested next step: " + judgment.next_action)
                        if judgment.decision == "blocked" or process_corrections >= 2:
                            stuck_report = {**tracker.diagnosis(), "mode": "external_blocker" if judgment.decision == "blocked" else "verifier", "reason": judgment.reason, "tweak": judgment.next_action}
                            force_final_next = True
                    else:
                        process_corrections = 0
                        tracker.rearm()
            yield StreamChunk(type="reward", content="", data={
                "type": "reward", "stage": "turn", "turn": state.turn, "reward": round(reward, 2),
                "average": round(tracker.ema, 2), "new_evidence": signals.new_evidence,
                "todos_completed": signals.todos_completed, "files_changed": signals.files_changed,
                "failures": len(signals.failures), "repeated_calls": signals.repeated_calls,
            })
            # The stuck lever: the reward has stayed flat or negative long enough that more
            # turns are guesses. Summarize what is known, then let the user decide.
            if (self.synthesis_level != "off" and stuck_report is None and tracker.stuck()
                    and state.turn < self.max_iterations):
                stuck_report = tracker.diagnosis()
                logger.warning("[dev_stop] trace=%s turn=%d cause=stalled mode=%s average=%.3f",
                               trace_id, state.turn, stuck_report["mode"], tracker.ema)
                force_final_next = True
                yield StreamChunk(type="stuck", content=f"I'm not making progress: {stuck_report['reason']}. "
                                  "I'll summarize what I have, then ask how you'd like to continue.",
                                  data={"type": "stuck", **stuck_report})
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


def _stuck_card(report: dict, pending_todos: list) -> StreamChunk:
    """The stuck lever's question to the user, on the existing clarification card."""
    left = f" {len(pending_todos)} plan step{'s' if len(pending_todos) != 1 else ''} still open." if pending_todos else ""
    kind = "blocked" if report.get("mode") == "external_blocker" else "review" if report.get("mode") == "verifier" else "stuck"
    question = "A dependency needs your input." if kind == "blocked" else "The review needs a decision before continuing." if kind == "review" else "I'm stuck. How would you like to continue?"
    return StreamChunk(type="clarification_card", content=question, data={
        "clarification": {
            "question": question,
            "context": f"Why: {report['reason']}.{left}",
            "options": [
                {"label": "Continue with a tweak", "value": report["tweak"],
                 "description": "Keep going, with the change described here"},
                {"label": "Continue as is", "value": "Continue the plan as it was.",
                 "description": "Keep going without changes"},
                {"label": "Stop here", "value": "Stop here. I'll take it from here; don't make further changes.",
                 "description": "End the run and hand it back to you"},
            ],
            "allow_freetext": True,
            "card_type": kind,
        },
    })
