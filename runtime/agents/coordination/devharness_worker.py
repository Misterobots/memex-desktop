"""
devharness_worker.py — shared DevHarness worker runner for Swarm workers.

This module is called from both:
  - coordination/executor.py  (_run_worker DevHarness branch, Swarm workers)
  - main.py                   (_run_subagent, Task subagents)

It generalises the logic from main.py::_run_subagent into a synchronous
wrapper that matches the phidata _run_worker contract:
  run_devharness_worker(session, worker_id, role, scope, prompt, all_tool_defs) -> str

The function updates WorkerState, writes to the session scratchpad, and
pushes agent_event + file_change dicts into session.file_change_queue so
the orchestrator's existing drain-and-yield pipeline surfaces them in the UI.

Workers are fully autonomous and do NOT escalate (they run on the
role-assigned model only).  Escalation is a user-facing harness concept; Swarm
workers are orchestrated by the coordinator.  Workers also cannot spawn Task
subagents (depth cap = 1, same rule as existing _run_subagent).
"""

from __future__ import annotations

import asyncio
import logging
import time

from logger_setup import setup_logger

from config import (
    ANALYST_MODEL, CODER_MODEL, DEVOPS_MODEL,
    RESEARCHER_MODEL, VERIFIER_MODEL, SWARM_ARCHITECT_MODEL,
)
from coordination.session import CoordinatorSession, WorkerState
from coordination.workspace_ops import STRUCTURE_MARKERS
from coordination.failure_ladder import NO_SUMMARY_SENTINEL

logger = setup_logger("devharness_worker")

# Roles that can be run as DevHarness workers.  Phase A focuses on
# coder/devops/architect; researcher/analyst/verifier added in Phase C.
DEVHARNESS_ELIGIBLE_ROLES = frozenset({
    "architect", "coder", "devops", "researcher", "analyst", "verifier",
})

# Swarm architect is a design/planning role → reasoning model
# (SWARM_ARCHITECT_MODEL), decoupled from the code-solver ARCHITECT_MODEL the
# MarsRL chat path uses.  See config.py for the rationale.
_ROLE_MODELS: dict[str, str] = {
    "coder": CODER_MODEL,
    "architect": SWARM_ARCHITECT_MODEL,
    "devops": DEVOPS_MODEL,
    "researcher": RESEARCHER_MODEL,
    "analyst": ANALYST_MODEL,
    "verifier": VERIFIER_MODEL,
}

# Tool names allowed per role (subset of DEV_TOOL_DEFINITIONS + kb_search).
# Task is excluded for all roles — no recursive subagent spawning.
_ROLE_ALLOWED_TOOLS: dict[str, frozenset] = {
    "coder": frozenset({
        "read_file", "write_file", "edit_file", "list_directory",
        "glob", "grep", "run_command", "git", "TodoWrite", "promote_todo",
        "web_search", "web_fetch", "kb_search",
    }),
    "architect": frozenset({
        "read_file", "write_file", "edit_file", "list_directory",
        "glob", "grep", "run_command", "git", "TodoWrite", "promote_todo",
        "web_search", "web_fetch", "kb_search",
    }),
    "devops": frozenset({
        "read_file", "write_file", "edit_file", "list_directory",
        "glob", "grep", "run_command", "git", "TodoWrite", "promote_todo",
        "web_search", "web_fetch",
    }),
    "researcher": frozenset({
        "read_file", "list_directory", "glob", "grep",
        "web_search", "web_fetch", "TodoWrite", "promote_todo",
    }),
    "analyst": frozenset({
        "read_file", "list_directory", "glob", "grep", "TodoWrite", "promote_todo",
    }),
    "verifier": frozenset({
        "read_file", "list_directory", "glob", "grep",
    }),
}

_ROLE_SYSTEM: dict[str, str] = {
    "coder": (
        "You are a coder in a multi-agent swarm working on a codebase task in /workspace. "
        "Use read_file/glob/grep to understand the code before changing it. "
        "Use edit_file for precise edits to existing files; reserve write_file for new files. "
        "Use run_command to run tests and verify your changes. "
        "Use kb_search to look up existing patterns and architectural decisions in the knowledge base. "
        "Use TodoWrite to plan multi-step work. "
        "End with a concise summary of all changes made."
    ),
    "architect": (
        "You are an architect in a multi-agent swarm working on a codebase task in /workspace. "
        "Design and implement solutions — explore structure with read_file/glob/grep, "
        "apply precise edits with edit_file, and look up prior art with kb_search. "
        "Use TodoWrite to plan multi-step work. "
        "End with a concise summary of all changes made and key design decisions."
    ),
    "devops": (
        "You are a devops engineer in a multi-agent swarm working in /workspace. "
        "Manage infrastructure, configuration, CI, and deployment tasks using "
        "read_file, edit_file, glob, grep, run_command, and git. "
        "End with a summary of all changes made and any commands that need to run in production."
    ),
    "researcher": (
        "You are a researcher in a multi-agent swarm. Investigate the given question thoroughly. "
        "Use web_search and web_fetch to find up-to-date information, and read_file/glob/grep "
        "to search the local codebase. "
        "Provide factual, well-structured findings with sources. State uncertainty explicitly."
    ),
    "analyst": (
        "You are a data analyst in a multi-agent swarm. Analyse the provided information "
        "and produce thorough, evidence-backed analysis. "
        "Use read_file and grep to examine relevant files. "
        "Structure your output with clear headings and supporting evidence."
    ),
    "verifier": (
        "You are a verifier with fresh eyes reviewing the work product against the given criteria. "
        "Check for correctness, completeness, and consistency. "
        "Use read_file/glob/grep to examine the actual code and files. "
        "For each criterion report PASS, FAIL, or INCONCLUSIVE with concrete file and test evidence. "
        "A proposed check is not an executed check. Missing evidence is INCONCLUSIVE. "
        "Inspect the actual work independently of builder claims and identify actionable repairs. "
        "End with exactly one standalone VERDICT: PASS, VERDICT: FAIL, or VERDICT: INCONCLUSIVE. "
        "Only use PASS when every required criterion has supporting evidence."
    ),
}

_WORKER_CLAUSE = (
    "You are one worker dispatched by the coordinator. Only the coordinator can "
    "delegate another agent unless an actual delegation tool is provided. A subprocess, "
    "second script execution, or simulated worker is not agent delegation. Report that "
    "capability as unavailable when you cannot perform it. Cite actual tool results; "
    "do not label a criterion passed merely because it is marked complete in a todo list.\n"
    "Approvals belong to the user. When a permission prompt or approval gate stops you, do not "
    "work around it or answer it: stop and end with NEXT: BLOCKED: needs <the exact decision>. "
    "A permission prompt is unfinished work, not a failure. A yes covers only the prompt it answered.\n"
    "Quality over speed: a checked result beats a fast one. Take the extra step to verify when it "
    "changes whether the work is right; skip steps that only make the report longer."
)


def compose_worker_system(role: str, tool_guidance: str, pioneer: dict | None, contract=None) -> str:
    """Contract first, then how to work, then the shared worker rules, then persona as style."""
    from prompts.role_contracts import RETURN_BLOCK_SPEC, contract_text, persona_style
    parts = [contract_text(role, contract), tool_guidance, _WORKER_CLAUSE, RETURN_BLOCK_SPEC, persona_style(pioneer)]
    return "\n\n".join(p for p in parts if p)


_BRIEF_LEN = 80
_MAX_WORKER_ITERS = 16
_FOLLOWUP_ITERS = 2  # return-block / consult-citation re-prompts

class WorkerExecutionError(RuntimeError):
    """A worker's own run failed, and the run must not be reported as a completed step.

    This used to be a returned string ("Worker (analyst) failed: ..."), which the
    caller then wrote into the scratchpad as the worker's summary while marking the
    worker COMPLETED — so a step that died instantly read as "completed (0.0s)" and
    the run's failure count stayed at zero. Raising lets the existing failure handler
    record FAILED, and the class lets the coordinator pick a recovery instead of
    pattern-matching prose.
    """

    def __init__(self, message: str, failure_class: str = "worker_error"):
        super().__init__(message)
        self.failure_class = failure_class


def classify_worker_failure(exc: BaseException) -> str:
    if isinstance(exc, (FileNotFoundError, NotADirectoryError, PermissionError)):
        return "workspace_structure"
    if any(marker in str(exc).lower() for marker in STRUCTURE_MARKERS):
        return "workspace_structure"
    return "worker_error"


def _brief(obj, n: int = _BRIEF_LEN) -> str:
    s = str(obj)
    return s if len(s) <= n else s[:n] + "…"


# The one argument that says what a tool call touched, in the order the sandbox tools
# actually name it. A tool event with no subject degrades to "write_file completed.",
# which tells a reader nothing about what the Pioneer did.
_SUBJECT_KEYS = ("path", "file_path", "command", "url", "query", "pattern", "dir", "directory")


def _tool_subject(args) -> str:
    if not isinstance(args, dict):
        return ""
    for subject_key in _SUBJECT_KEYS:
        value = args.get(subject_key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _stamp(d: dict, *, agent_name: str, attribution: dict,
           event_type: str | None = None) -> dict:
    """Bind one event to the worker that produced it.

    This is the whole difference between a Pioneer card showing its work and showing
    "Waiting for the first update…": the desktop's roster reducer treats an event with
    no worker_id (and no label already bound to a known worker) as control-plane
    narration and drops it. An un-stamped event is not merely unlabelled, it is
    invisible.
    """
    d.setdefault("agent_name", agent_name)
    d.update({k: v for k, v in attribution.items() if k not in d})
    if event_type:
        d["event_type"] = event_type
    return d


def _chunk_to_dict(ch) -> dict | None:
    """Convert a StreamChunk to the dict format the orchestrator SSE pipeline expects.

    Returns None for chunk types the SSE contract has no shape for (content — the
    worker's own prose is collected separately and published as a coalesced thought).
    Everything else, tool events included, is forwarded; the caller stamps it with
    worker_id/pioneer_name so the desktop can bind it to one Pioneer card.
    """
    if ch.type == "file_change":
        return {"type": "file_change", "content": ch.data or {}}
    if ch.type == "agent_event":
        d: dict = {"type": "agent_event", "content": ch.content or ""}
        if ch.agent_name:
            d["agent_name"] = ch.agent_name
        if ch.event_type:
            d["event_type"] = ch.event_type
        return d
    if ch.type == "todo":
        return {"type": "todo", "content": ch.data or {"todos": []}}
        
    if ch.type in ("tool_start", "tool_progress", "tool_result", "tool_approval_needed"):
        d = {"type": ch.type, "content": ch.content or ""}
        if ch.tool_name is not None:
            d["tool_name"] = ch.tool_name
        if ch.tool_call_id is not None:
            d["tool_call_id"] = ch.tool_call_id
        if ch.tool_input is not None:
            d["tool_input"] = ch.tool_input
        if getattr(ch, "tool_progress", None) is not None:
            d["tool_progress"] = ch.tool_progress
        if getattr(ch, "artifacts", None) is not None:
            d["artifacts"] = ch.artifacts
        return d

    return None


def _exec_sandbox(tool_name: str, args: dict, session_queue, container_name: str | None = None,
                  attribution: dict | None = None) -> str:
    """Run a sandbox tool, route file_change events directly into the session queue.

    The file_change sink collects raw dicts ({"type":"file_change","content":{...}})
    and pushes them into session_queue so the orchestrator's drain-and-yield loop
    surfaces them in the UI while the worker is still running.

    container_name (may be None) is set on sandbox_identity for the duration of
    this call, mirroring the file_change_sink bracketing immediately below —
    same thread, same "set at the start of the executor-thread function, clear
    in finally" pattern. None means "use the default" (sandbox_identity falls
    back to SANDBOX_CONTAINER itself).

    attribution (worker_id/pioneer_name) is merged into every event pushed here.
    These dicts bypass _chunk_to_dict, so without this they reached the desktop
    unattributed and the roster reducer dropped them.
    """
    from tools.sandbox_ops import execute_tool as _sandbox_execute
    from tools.file_change_sink import set_file_change_sink
    from coordination.sandbox_identity import set_current_container
    collected: list[dict] = []
    set_file_change_sink(collected.append)
    set_current_container(container_name)
    try:
        result = _sandbox_execute(tool_name, args)
    finally:
        set_file_change_sink(None)
        set_current_container(None)
    for fc in collected:
        if attribution:
            fc = {**fc, **{k: v for k, v in attribution.items() if k not in fc}}
        try:
            session_queue.put_nowait(fc)
        except Exception:
            pass
    return result


def _exec_mcp(session_id: str, dev_name: str, args: dict) -> str:
    """Execute a mounted MCP tool (web_search/web_fetch) under a minted ephemeral card."""
    _DEV_MCP = {
        "web_search": ("hive.browser.search", "browser_search"),
        "web_fetch": ("hive.browser.fetch", "browser_fetch"),
    }
    mapping = _DEV_MCP.get(dev_name)
    if not mapping:
        return f"Unknown MCP tool: {dev_name}"
    hive_name, _cap = mapping
    try:
        from security.token_issuer import EphemeralAgentCard, get_token_issuer
        from mcp.tool_hooks import ToolHookRegistry
        caps = sorted({c for (_, c) in _DEV_MCP.values()})
        card = EphemeralAgentCard(
            template_id="swarm_worker_dev", template_version="1.0",
            agent_name=f"SwarmWorker_{session_id}", activated_capabilities=caps,
            security_level="L2_USER", user_id=session_id, session_id=session_id, expiry_hours=2,
        )
        token = get_token_issuer().issue_token(card)
        reg = ToolHookRegistry()
        result = reg.execute(hive_name, args, f"Bearer {token}")
        texts = [c.get("text", "") for c in result.get("content", []) if c.get("type") == "text"]
        body = "\n".join(t for t in texts if t) or "(no output)"
        return ("Error: " + body) if result.get("isError") else body
    except Exception as e:
        logger.warning(f"[devharness_worker] MCP tool {dev_name} failed: {e}")
        return f"MCP tool error: {e}"


def _exec_kb_search(args: dict) -> str:
    from tools.kb_tool import kb_search
    return kb_search(args.get("query", ""), limit=args.get("limit", 5))


def _exec_todowrite(args: dict):
    from dev_harness.history import StreamChunk
    todos = args.get("todos", [])
    done = sum(1 for t in todos if t.get("status") == "completed")
    chunk = StreamChunk(type="todo", content="", data={"todos": todos})
    return f"Updated todo list ({done}/{len(todos)} complete).", [chunk]


def _record_stuck_lesson(role: str, task: str, chunk) -> None:
    """Plan D2: the stuck lever fired; keep its reason and tweak as a lesson for this role (background)."""
    clar = (chunk.data or {}).get("clarification") if isinstance(chunk.data, dict) else None
    if not isinstance(clar, dict) or not str(clar.get("context", "")).startswith("Why:"):
        return
    reason = str(clar["context"])[4:].strip().split(". ")[0].rstrip(".")
    options = clar.get("options") or []
    tweak = str(options[0].get("value", "")) if options and isinstance(options[0], dict) else ""
    import threading
    from coordination import lessons
    threading.Thread(target=lessons.on_stuck, args=(role, task[:400], {"reason": reason, "tweak": tweak}),
                     daemon=True).start()


def _exec_promote_todo(args: dict, todos: list[dict], promote, role: str) -> str:
    """Promote one todo onto the run's work-item board (WORK_ITEMS.md section 6)."""
    if promote is None:
        return "ERROR: promote_todo works only inside a coordinated run."
    try:
        index = int(args.get("index"))
    except (TypeError, ValueError):
        return "ERROR: index must be an integer."
    if not 0 <= index < len(todos):
        return f"ERROR: no todo at index {index}; your latest TodoWrite list has {len(todos)} item(s)."
    destination = str(args.get("destination") or role).strip().lower() or role
    try:
        item_id = promote(todos[index], destination)
    except Exception as exc:
        return f"ERROR: could not promote the todo: {exc}"
    return f"Promoted todo {index} to work item {item_id} for {destination}."


async def _run_async(
    session_id: str,
    file_change_queue,
    role: str,
    system_prompt: str,
    model: str,
    tool_defs: list,
    prompt: str,
    host_url: str | None = None,
    pioneer: dict | None = None,
    container_name: str | None = None,
    context_profile: str | None = None,
    task_mode: str = "project",
    worker_id: str = "",
    action_recorder=None,
    contract=None,
    promote=None,
    refocus: bool = True,
    refocus_at_tokens: int | None = None,
    spec_ref: str = "",
    mode: str | None = None,
    expert_ref: str = "",
    consult_session=None,
    expert_tools: list | None = None,
):
    """Async core: runs the DevHarness loop, publishing this worker's activity live.

    Returns the worker's summary text. Raises WorkerExecutionError when the run
    itself fails, carrying a failure_class the coordinator can act on.

    Events go into file_change_queue as they happen rather than being collected and
    flushed after the run: a serial implementation worker blocks the orchestrator's
    generator for its whole duration, so a batched flush meant a Pioneer's entire
    activity log arrived only after it had already finished.
    """
    from dev_harness.history import History, UserMessage, StreamChunk
    from dev_harness.loop import DevHarness
    from dev_harness.router import ModelRouter
    from providers.coordination_client import devharness_provider
    from prompts.role_contracts import AUTOMATED_REMINDER, RETURN_BLOCK_REMINDER, is_blocked, parse_return_block

    system_prompt = compose_worker_system(role, system_prompt, pioneer, contract)
    from specs.runtime import append_layers, guidance_layers
    system_prompt, layer_report = append_layers(system_prompt, guidance_layers(role, prompt, mode=mode))
    history = History(system=system_prompt, turns=[UserMessage(prompt)])
    primary = devharness_provider(
        model, host_url, context_profile=context_profile, task_mode=task_mode,
    )
    # Workers don't escalate — the coordinator assigns their model, not the harness.
    router = ModelRouter(primary=primary, escalation_targets=[], enabled=False)

    agent_name = f"swarm:{role}"
    attribution = {"worker_id": worker_id} if worker_id else {}
    if pioneer:
        attribution["pioneer_name"] = pioneer["name"]

    def _publish(d: dict, *, event_type: str | None = None) -> None:
        """Stamp one event with this worker's identity and queue it immediately."""
        _stamp(d, agent_name=agent_name, attribution=attribution, event_type=event_type)
        try:
            file_change_queue.put_nowait(d)
        except Exception:
            pass

    _publish({"type": "agent_event", "content": f"Started [{role}]: {_brief(prompt, 120)}"},
             event_type="status")
    parts: list[str] = []
    streamed_text_chars = 0
    if layer_report or spec_ref:
        _publish({"type": "guidance_layers", "layers": layer_report, "spec_ref": spec_ref})

    def _publish_progress(text: str) -> None:
        if text:
            _publish({"type": "agent_event", "content": text}, event_type="progress")

    latest_todos: list[dict] = []

    async def _exec(cid: str, tname: str, targs: dict):
        if tname == "TodoWrite":
            latest_todos[:] = [t for t in (targs.get("todos") or []) if isinstance(t, dict)]
            result, chunks = _exec_todowrite(targs)
            return result, chunks
        if tname == "promote_todo":
            return _exec_promote_todo(targs, latest_todos, promote, role)
        if tname == "consult_expert":
            if consult_session is None:
                return "Error: no experts are available in this run."
            from coordination import experts
            return await experts.consult(consult_session, worker_id or role, targs, _run_expert, publish=_publish)
        if tname == "kb_search":
            loop = asyncio.get_running_loop()
            return await loop.run_in_executor(None, _exec_kb_search, targs)
        if tname in ("web_search", "web_fetch"):
            loop = asyncio.get_running_loop()
            return await loop.run_in_executor(
                None, _exec_mcp, session_id, tname, targs
            )
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            None, _exec_sandbox, tname, targs, file_change_queue, container_name,
            attribution,
        )

    async def _run_expert(ref, spec, system, past, message):
        """Plan G2: one expert turn, read-only (G1 gate + guarded executor), continuing its warm history."""
        from dev_harness.permissions import ExpertGate, expert_tool_defs, guard_expert_executor
        from dev_harness.history import AssistantMessage

        async def expert_exec(cid, tname, targs):
            if tname == "consult_expert":
                return "Error: experts don't consult other experts."
            return await _exec(cid, tname, targs)
        turns = [UserMessage(t) if r == "user" else AssistantMessage(t) for r, t in past] + [UserMessage(message)]
        pinned = getattr(getattr(spec, "model", None), "pinned", None)
        expert_router = ModelRouter(primary=devharness_provider(
            pinned.model if pinned else model, host_url, context_profile=context_profile, task_mode=task_mode,
        ), escalation_targets=[], enabled=False)
        out: list[str] = []
        _publish({"type": "agent_event", "content": f"Consulting {spec.name}"}, event_type="status")
        async for ch in DevHarness(max_iterations=_MAX_WORKER_ITERS).run(
            History(system=system, turns=turns), expert_tool_defs(expert_tools or []), guard_expert_executor(expert_exec, ref),
            expert_router, gate=ExpertGate(ref),
        ):
            if ch.type == "content":
                out.append(ch.content or "")
        return "".join(out)

    async def _exec_recorded(cid, tname, targs):
        if action_recorder:
            action_recorder(worker_id, cid, tname, targs, "running")
        try:
            result = await _exec(cid, tname, targs)
        except BaseException:
            if action_recorder:
                action_recorder(worker_id, cid, tname, targs, "interrupted")
            raise
        if action_recorder:
            output = result[0] if isinstance(result, tuple) else result
            action_recorder(worker_id, cid, tname, targs, "completed", str(output))
        return result

    executor, gate = _exec_recorded, None
    if expert_ref:  # plan G1: refused at the gate and again at execution, whatever the prompt says
        from dev_harness.permissions import ExpertGate, guard_expert_executor
        executor, gate = guard_expert_executor(_exec_recorded, expert_ref), ExpertGate(expert_ref)

    for attempt in range(2):
        try:
            # A re-prompt only asks for the closing block of work already done: no verifier
            # (it would reject the block alone and restart the research) and a short cap.
            harness = (DevHarness(max_iterations=_MAX_WORKER_ITERS, refocus=refocus,
                                  refocus_at_tokens=refocus_at_tokens) if attempt == 0 else
                       DevHarness(max_iterations=_FOLLOWUP_ITERS, refocus=False, review=False))
            async for ch in harness.run(
                history, tool_defs, executor, router, **({"gate": gate} if gate is not None else {})
            ):
                if ch.type == "clarification_card":
                    _record_stuck_lesson(role, prompt, ch)
                if ch.type == "generation_delta":
                    # Preserve the local provider channels separately for desktop rendering.
                    delta = ch.data if isinstance(ch.data, dict) else {}
                    channel = str(delta.get("channel") or "")
                    text = delta.get("text")
                    if channel == "text" and isinstance(text, str) and text:
                        streamed_text_chars += len(text)
                        _publish_progress(text)
                    elif channel == "thinking" and isinstance(text, str) and text:
                        _publish({"type": "generation_delta", "channel": "thinking", "text": text})
                    continue
                if ch.type == "content":
                    parts.append(ch.content)
                    duplicate = min(streamed_text_chars, len(ch.content))
                    streamed_text_chars -= duplicate
                    _publish_progress(ch.content[duplicate:])
                    continue
                if ch.type in ("tool_start", "tool_result"):
                    streamed_text_chars = 0
                d = _chunk_to_dict(ch)
                if d is None:
                    continue
                if d.get("type") == "tool_start" and not d.get("content"):
                    d["content"] = f"{d.get('tool_name') or 'tool'} {_brief(_tool_subject(d.get('tool_input')), 90)}".strip()
                _publish(d)
        except Exception as e:
            logger.error(f"[devharness_worker] {role} worker failed: {e}", exc_info=True)
            _publish({"type": "agent_event", "content": f"Worker error: {e}"},
                     event_type="error")
            raise WorkerExecutionError(
                f"Worker ({role}) failed: {e}", classify_worker_failure(e),
            ) from e
        text = "".join(parts)
        parsed = parse_return_block(text) if text.strip() else None
        consult_problems: list[str] = []
        if parsed is not None and consult_session is not None:
            from coordination import experts
            consult_problems = experts.evidence_problems(parsed, experts.ledger_for(consult_session), worker_id or role)
        if attempt or not text.strip() or (parsed is not None and not consult_problems):
            if consult_problems:
                _publish({"type": "consult_evidence", "problems": consult_problems}, event_type="status")
            break
        if consult_problems:  # plan G2: a consult the caller relied on must be cited
            history.turns.append(UserMessage(AUTOMATED_REMINDER + "Fix your return block's EVIDENCE: "
                                             + "; ".join(consult_problems) + "."))
            _publish({"type": "agent_event", "content": "Asked to cite the expert consult in EVIDENCE."}, event_type="status")
            continue
        history.turns.append(UserMessage(AUTOMATED_REMINDER + RETURN_BLOCK_REMINDER))
        _publish({"type": "agent_event", "content": "Asked for the missing return block."}, event_type="status")

    summary = "".join(parts).strip()
    if not summary:
        # No text means no work. Returning the placeholder instead — which is what this
        # line used to do — made the failure look like a finding, because the placeholder
        # is non-empty: on 2026-10-06 two perspective lenses whose model call died on a
        # 300s read timeout came back holding "(worker produced no summary)" and were
        # recorded completed and synthesised into the matrix. Raising puts the failure in
        # `worker.state` and `failure_class`, where the ladder can act on it.
        raise WorkerExecutionError(
            f"Worker ({role}) produced no output — the model call returned no text",
            "empty_result",
        )
    block = parse_return_block(summary)
    _publish({"type": "return_block", "block": block, "structured": block is not None})
    blocked_on = is_blocked(block)
    if blocked_on:
        # Relayed verbatim: the user sees the worker's own words, not a paraphrase (B4).
        _publish({"type": "needs_user", "decision": blocked_on, "content": f"Needs your decision: {blocked_on}"},
                 event_type="status")
    _publish({"type": "agent_event", "content": "Finished."}, event_type="status")
    return summary


def _run_on_harness(session, worker_id: str, role: str, spec_cfg, prompt: str, file_change_queue) -> str:
    """Plan H1: this member runs on Claude Code or Codex in a hardened container (runtime/agents/harness)."""
    from harness import runner
    from harness.worker import run_member
    caps_spec = spec_cfg.harness
    caps = runner.Caps(max_turns=getattr(caps_spec, "max_turns", 30), budget_usd=getattr(caps_spec, "budget_usd", 2.0),
                       wall_clock_s=60 * getattr(caps_spec, "wall_clock_min", 30))
    opts = (getattr(session, "recovery_contract", {}) or {}).get("options") or {}
    mode = "plan" if opts.get("plan_mode") else "default"
    attribution = {"worker_id": worker_id}

    def publish(d: dict) -> None:
        _stamp(d, agent_name=f"swarm:{role}", attribution=attribution, event_type=d.get("event_type"))
        try:
            file_change_queue.put_nowait(d)
        except Exception:
            pass
    publish({"type": "agent_event", "content": f"Started [{role}] on {spec_cfg.runtime}", "event_type": "status"})
    return run_member(session, worker_id, spec_cfg.runtime, prompt, mode=mode, model=getattr(caps_spec, "model", None),
                      caps=caps, publish=publish)


def _promoter(session):
    """The run's promote callback: the coordinator creates the item on the worker's behalf (workers never create)."""
    run = getattr(session, "coordination_id", None)
    if not run:
        return None
    owner = str(session.owner_id) if getattr(session, "owner_id", None) is not None else "anonymous"

    def promote(todo: dict, destination: str) -> str:
        from work_items import store
        store.init_table()
        return store.promote_todo(run, owner, todo, destination, actor="coordinator")
    return promote


def run_devharness_worker(
    session: CoordinatorSession,
    worker_id: str,
    role: str,
    scope: str,
    prompt: str,
    all_tool_defs: list,
    container_name: str | None = None,
    model_name: str | None = None,
    host_url: str | None = None,
    context_profile: str | None = None,
    task_mode: str = "project",
) -> str:
    """Synchronous worker runner — matches the phidata _run_worker return contract.

    Called from ThreadPoolExecutor threads (parallel workers) or the orchestrator
    main thread (sequential implementation workers).  Updates WorkerState, writes
    the result to the session scratchpad, and drains accumulated agent_event /
    file_change / todo dicts into session.file_change_queue for the SSE generator.

    container_name (may be None — see sandbox_identity.py) scopes every sandbox
    tool call this worker makes to a specific per-session Docker container
    instead of the shared default.
    """
    worker = session.workers[worker_id]
    worker.state = WorkerState.RUNNING
    worker.started_at = time.time()
    try:
        import swarm_run_store
        swarm_run_store.upsert_worker(
            session.coordination_id, worker_id, worker.role, worker.task,
            worker.phase, (worker.pioneer or {}).get("name"), status="running",
            started_at=worker.started_at,
        )
    except Exception:
        pass

    role_lower = role.lower()
    model = model_name or _ROLE_MODELS.get(role_lower, SWARM_ARCHITECT_MODEL)
    from specs.runtime import worker_config
    spec_cfg = worker_config(role_lower, getattr(session, "run_mode", "") or None)
    system_prompt = spec_cfg.notes or _ROLE_SYSTEM.get(role_lower, _ROLE_SYSTEM["coder"])
    allowed = spec_cfg.tools if spec_cfg.tools is not None else _ROLE_ALLOWED_TOOLS.get(role_lower, _ROLE_ALLOWED_TOOLS["coder"])
    allowed = allowed - {"Task"}  # workers never spawn agents, whatever a spec says
    from dev_harness.tool_defs import PROMOTE_TODO_TOOL
    candidates = list(all_tool_defs) + ([PROMOTE_TODO_TOOL] if getattr(session, "coordination_id", None) else [])
    tool_defs = [t for t in candidates if t["function"]["name"] in allowed]
    if getattr(spec_cfg, "runtime", "memex") != "memex":
        return _run_on_harness(session, worker_id, role_lower, spec_cfg, prompt, session.file_change_queue)
    expert_ref = spec_cfg.source if spec_cfg.kind == "expert" else ""
    if expert_ref:  # plan G1: an expert is only ever offered its read-only allowlist
        from dev_harness.permissions import expert_tool_defs
        tool_defs = expert_tool_defs(tool_defs)
    consult_session = None
    if not expert_ref and getattr(session, "coordination_id", None):
        from coordination import experts
        if experts.available():  # plan G2: workers may consult experts when the run has any
            from dev_harness.tool_defs import CONSULT_EXPERT_TOOL
            tool_defs = tool_defs + [CONSULT_EXPERT_TOOL]
            consult_session = session

    try:
        pioneer_name = worker.pioneer.get("full_name", "") if worker.pioneer else ""
        logger.info(
            "[devharness_worker] %s (%s, %s) → %s",
            worker_id, role_lower, model, pioneer_name or "no pioneer",
        )
        if worker.cancel_flag.is_set():
            worker.state = WorkerState.CANCELLED
            return ""

        # Plan B7: orientation first (work item, goal, earlier attempts, check-state rule), then the task.
        from coordination.orientation import preamble_for
        orientation = preamble_for(session, worker_id)
        if orientation:
            prompt = f"{orientation}\n\n## Your task\n{prompt}"

        summary = asyncio.run(_run_async(
            session.session_id,
            session.file_change_queue,
            role_lower,
            system_prompt,
            model,
            tool_defs,
            prompt,
            host_url=host_url,
            pioneer=worker.pioneer,
            container_name=container_name,
            context_profile=context_profile,
            task_mode=task_mode,
            worker_id=worker_id,
            action_recorder=session.record_action,
            contract=spec_cfg.contract,
            promote=_promoter(session),
            refocus=spec_cfg.refocus,
            refocus_at_tokens=spec_cfg.refocus_at_tokens,
            spec_ref=spec_cfg.source,
            mode=getattr(session, "run_mode", "") or None,
            expert_ref=expert_ref,
            consult_session=consult_session,
            expert_tools=list(all_tool_defs) if consult_session is not None else None,
        ))

        worker.result = summary
        worker.state = WorkerState.COMPLETED
        worker.completed_at = time.time()
        try:
            swarm_run_store.upsert_worker(
                session.coordination_id, worker_id, worker.role, worker.task,
                worker.phase, (worker.pioneer or {}).get("name"), status="completed",
                output=summary, completed_at=worker.completed_at,
            )
        except Exception:
            pass

        safe_role = "".join(c if c.isalnum() or c in "_-" else "_" for c in role_lower)
        filename = f"{worker.phase}_{safe_role}_{worker_id}.md"
        session.write_to_scratchpad(filename, f"# {role} — {worker.task}\n\n{summary}")

        return summary

    except Exception as e:
        worker.state = WorkerState.FAILED
        worker.error = str(e)
        worker.failure_class = getattr(e, "failure_class", "worker_error")
        worker.completed_at = time.time()
        try:
            swarm_run_store.upsert_worker(
                session.coordination_id, worker_id, worker.role, worker.task,
                worker.phase, (worker.pioneer or {}).get("name"), status="failed",
                output=worker.error, completed_at=worker.completed_at,
            )
        except Exception:
            pass
        logger.error(
            f"[devharness_worker] worker {worker_id} ({role}) failed: {e}", exc_info=True
        )
        return f"ERROR: {e}"
