"""Restore-map compaction for the DevHarness loop (plan E1, template from B6: prompts/restore_map.md).

When the conversation passes ``compact_at_tokens`` (estimated at ~4 characters per token):

1. The agent is asked, in an automated message, to fill in the restore map: goal in the user's words,
   active work items, decisions with reasons, open questions, files read, files only referenced, and
   the next step.
2. The history is compacted: the first user message (the request), the filled restore map, and the
   most recent turns are kept; everything between is dropped.
3. The map is re-injected as an automated message (``_REMINDER_NOTE`` prefix), so it can never be mistaken
   for the user.

If the agent's map is missing a section or the model call fails, the loop falls back to plain compaction
(request + a short "earlier turns removed" note + recent turns) and flags it in the stream, so a lossy
compaction is never silent.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

from dev_harness.history import AssistantMessage, History, ToolResults, UserMessage

REMINDER = "[Automated reminder from Memex, not from the user.]\n"  # equals loop._REMINDER_NOTE (tested)
SECTIONS = (
    ("goal", "Goal (user's words)"),
    ("work_items", "Active work items"),
    ("decisions", "Decisions and reasons"),
    ("open_questions", "Open questions"),
    ("files_read", "Files read"),
    ("files_referenced", "Files only referenced (not read)"),
    ("next_step", "Next step"),
)
DEFAULT_COMPACT_AT_TOKENS = 24000
KEEP_TURNS = 6
MAX_COMPACTIONS = 3
_TEMPLATE = Path(__file__).resolve().parents[1] / "prompts" / "restore_map.md"


def compact_at_tokens(override: int | None = None) -> int:
    if override:
        return int(override)
    try:
        return int(os.getenv("MEMEX_COMPACT_AT_TOKENS", "") or DEFAULT_COMPACT_AT_TOKENS)
    except ValueError:
        return DEFAULT_COMPACT_AT_TOKENS


def estimate_tokens(history: History) -> int:
    chars = len(history.system or "")
    for turn in history.turns:
        if isinstance(turn, (UserMessage, AssistantMessage)):
            chars += len(turn.content or "")
            for call in getattr(turn, "tool_calls", None) or []:
                chars += len(str(call.args))
        elif isinstance(turn, ToolResults):
            chars += sum(len(r.output or "") for r in turn.items)
    return chars // 4


def map_request() -> str:
    """The automated message that asks the agent to fill in the restore map."""
    headings = "\n".join(f"## {title}\n<fill in, or 'none'>" for _, title in SECTIONS)
    return (REMINDER + "Your context is about to be compacted. Before it is, write the restore map you will "
            "work from afterwards. Reply with only the map below, every heading kept, each filled in from "
            "what you actually did and saw (write 'none' where empty). Do not call tools.\n\n" + headings)


def parse_restore_map(text: str) -> dict[str, str] | None:
    """The filled sections, or None when any section is missing or still a placeholder."""
    found: dict[str, str] = {}
    titles = {title.lower(): key for key, title in SECTIONS}
    current = None
    for line in (text or "").splitlines():
        m = re.match(r"^\s*#{1,4}\s*(.+?)\s*$", line)
        if m and m.group(1).lower() in titles:
            current = titles[m.group(1).lower()]
            found[current] = ""
            continue
        if current:
            found[current] = (found[current] + "\n" + line).strip()
    if any(not found.get(key) or "<fill in" in found[key] for key, _ in SECTIONS):
        return None
    return found


def render_restore_map(fields: dict[str, str]) -> str:
    """The B6 template filled in, prefixed so it reads as automated, never as the user."""
    body = _TEMPLATE.read_text(encoding="utf-8")
    body = "\n".join(l for l in body.splitlines() if not l.startswith("<!--")).strip()
    return REMINDER + body.format(**{k: fields.get(k, "none") for k, _ in SECTIONS})


def _tail_start(turns: list, keep: int) -> int:
    """Index where the kept tail starts, never orphaning tool results from their call."""
    start = max(len(turns) - keep, 0)
    while start > 0 and isinstance(turns[start], ToolResults):
        start -= 1
    return start


def compact(history: History, injected: str, keep: int = KEEP_TURNS) -> History:
    """Request + injected message + recent turns."""
    turns = history.turns
    first_user = next((i for i, t in enumerate(turns) if isinstance(t, UserMessage)), None)
    start = _tail_start(turns, keep)
    head = [turns[first_user]] if first_user is not None and first_user < start else []
    return History(system=history.system, turns=[*head, UserMessage(injected), *turns[start:]])


def fallback_note(dropped: int) -> str:
    return (REMINDER + f"[Conversation Summary]: {dropped} earlier turns were removed to fit the context. "
            "No restore map was available, so check the current state (files, results) before acting and "
            "never redo finished work.")


# -- refocus (plan E2, template from B6: prompts/refocus.md) ----------------------------------------------------

DEFAULT_REFOCUS_AT_TOKENS = 16000
_REFOCUS_TEMPLATE = Path(__file__).resolve().parents[1] / "prompts" / "refocus.md"


def refocus_at_tokens(override: int | None = None) -> int:
    if override:
        return int(override)
    try:
        return int(os.getenv("MEMEX_REFOCUS_AT_TOKENS", "") or DEFAULT_REFOCUS_AT_TOKENS)
    except ValueError:
        return DEFAULT_REFOCUS_AT_TOKENS


def refocus_text() -> str:
    """The three refocus questions, without the template's delivery comment."""
    body = _REFOCUS_TEMPLATE.read_text(encoding="utf-8")
    return "\n".join(l for l in body.splitlines() if not l.startswith("<!--")).strip()
