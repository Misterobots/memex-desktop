"""
permissions.py — the dev-harness permission gate.

Phase 1 scope: **plan mode** — a read-only restriction.  While plan mode is
active the harness allows only read/search tools (and the meta tools
TodoWrite/Task) and blocks every mutating tool, so the model must present a
plan and wait for the user to approve it (turn plan mode off) before editing.

The gate also owns the non-interactive approval modes used by the public chat
route.  `acceptEdits` auto-approves only direct file edits; shell, git, task,
and other mutating tools still go through the normal approval store.  `bypass`
is an explicit administrative mode and is enforced by the route before the
gate is constructed.
"""

from __future__ import annotations

# Tools that never mutate the workspace — always allowed, even in plan mode
# (incl. web research, which is read-only with respect to /workspace).
READ_ONLY_TOOLS = frozenset({
    "read_file", "list_directory", "glob", "grep", "web_search", "web_fetch",
})
# Harness meta tools always allowed in plan mode (pure planning, no mutations).
# NOTE: Task is intentionally NOT here — a subagent can make changes, so plan
# mode must block it too.
META_TOOLS = frozenset({"TodoWrite"})

# Only these tools are covered by the acceptEdits mode.  In particular, do not
# include `run_command`, `git`, or `Task`: those can create effects that are
# much broader than changing the file the user is reviewing.
EDIT_TOOLS = frozenset({"write_file", "edit_file"})

_VALID_MODES = ("default", "plan", "acceptEdits", "bypass")


class PermissionGate:
    def __init__(self, mode: str = "default"):
        self.mode = mode if mode in _VALID_MODES else "default"

    @property
    def plan_mode(self) -> bool:
        return self.mode == "plan"

    @property
    def bypass_mode(self) -> bool:
        return self.mode == "bypass"

    def auto_approve(self, tool_name: str) -> bool:
        """Return whether this mode suppresses the interactive approval card."""
        if self.mode == "bypass":
            return True
        return self.mode == "acceptEdits" and tool_name in EDIT_TOOLS

    def check(self, tool_name: str) -> tuple[bool, str]:
        """Return (allowed, reason).  reason is shown to the model when blocked."""
        if self.mode == "plan" and tool_name not in READ_ONLY_TOOLS and tool_name not in META_TOOLS:
            return False, (
                f"🛑 Plan mode is active — `{tool_name}` is blocked. Investigate with "
                "read/glob/grep, record your steps with TodoWrite, then present your plan "
                "and ask the user to approve it (turn off plan mode) before making changes."
            )
        return True, ""


# ── Experts (plan G1) ─────────────────────────────────────────────────────────
# A `kind: expert` agent advises; it never changes anything. Its tools are a hard allowlist enforced here,
# twice: by the gate before a call is dispatched, and by the executor wrapper at execution, so neither a
# prompt nor a tool list that slipped through can widen it. Every refused attempt is logged.
import logging as _logging

_expert_log = _logging.getLogger("dev_harness.permissions.expert")


def expert_tools() -> frozenset:
    from specs.schema import EXPERT_TOOLS
    return EXPERT_TOOLS


def expert_refusal(agent_ref: str, tool_name: str) -> str | None:
    """None when an expert may call ``tool_name``; otherwise the refusal shown to the model (and logged)."""
    if tool_name in expert_tools():
        return None
    _expert_log.warning("[expert] %s attempted %s: refused", agent_ref or "expert", tool_name)
    return (f"🛑 `{tool_name}` is not available to an expert. Experts advise and never edit, run commands, use git, "
            "claim work items or approve anything. Answer with what you found using read and research tools.")


class ExpertGate(PermissionGate):
    """PermissionGate for an expert: its mode's rules, then the expert allowlist."""

    def __init__(self, agent_ref: str, mode: str = "default"):
        super().__init__("default" if mode == "bypass" else mode)  # an expert never bypasses
        self.agent_ref = agent_ref

    def auto_approve(self, tool_name: str) -> bool:
        return False

    def check(self, tool_name: str) -> tuple[bool, str]:
        reason = expert_refusal(self.agent_ref, tool_name)
        if reason:
            return False, reason
        return super().check(tool_name)


def guard_expert_executor(executor, agent_ref: str):
    """Wrap a ToolExecutor so an expert's disallowed call is refused at execution, whatever the gate did."""
    async def guarded(call_id: str, name: str, args: dict):
        reason = expert_refusal(agent_ref, name)
        if reason:
            return f"Error: {reason}"
        return await executor(call_id, name, args)
    return guarded


def expert_tool_defs(tool_defs: list[dict]) -> list[dict]:
    """Only the definitions an expert may hold, so it is never offered a tool it can't use."""
    allowed = expert_tools()
    return [t for t in tool_defs if t.get("function", {}).get("name") in allowed]
