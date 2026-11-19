"""E1: restore-map compaction in the DevHarness loop."""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

from dev_harness import compaction  # noqa: E402
from dev_harness.base import ProviderResult  # noqa: E402
from dev_harness.history import AssistantMessage, History, ToolCall, ToolResult, ToolResults, UserMessage  # noqa: E402
from dev_harness.loop import DevHarness, _REMINDER_NOTE  # noqa: E402

GOOD_MAP = "\n".join(f"## {title}\n{key} filled" for key, title in compaction.SECTIONS)


def long_history(pairs=12, size=4000):
    h = History(system="sys")
    h.add_user("Add OAuth login to the app")
    for i in range(pairs):
        h.add_assistant("", [ToolCall(f"c{i}", "read_file", {"path": f"f{i}.py"})])
        h.add_tool_results([ToolResult(f"c{i}", "read_file", "x" * size)])
    return h


class MapRouter:
    """Answers the restore-map request with ``map_text``; otherwise finishes the task."""

    def __init__(self, map_text):
        self.map_text, self.map_requests, self.seen = map_text, 0, []

    def complete(self, history, tools, _state):
        last = history.turns[-1]
        if isinstance(last, UserMessage) and "restore map" in last.content:
            self.map_requests += 1
            assert tools == []
            return ProviderResult(text=self.map_text), []
        self.seen.append(list(history.turns))
        return ProviderResult(text="Done."), []


def run(router, history, compact_at=1000):
    async def go():
        async def execute(*_a):
            return "ok"
        return [c async for c in DevHarness(max_iterations=2, compact_at_tokens=compact_at).run(history, [], execute, router)]
    return asyncio.run(go())


def test_long_history_requests_the_map_compacts_and_reinjects_it():
    router, h = MapRouter(GOOD_MAP), long_history()
    before = compaction.estimate_tokens(h)
    chunks = run(router, h)
    assert router.map_requests == 1
    [note] = [c for c in chunks if isinstance(c.data, dict) and c.data.get("type") == "compaction"]
    assert note.data["restore_map"] is True and note.data["after_tokens"] < before
    turns = router.seen[0]
    assert turns[0].content == "Add OAuth login to the app", "the user's request is kept first"
    injected = turns[1].content
    assert injected.startswith(_REMINDER_NOTE) and "## Next step\nnext_step filled" in injected
    assert len(turns) <= compaction.KEEP_TURNS + 3


def test_invalid_map_falls_back_and_is_flagged():
    router, h = MapRouter("I'd rather not."), long_history()
    chunks = run(router, h)
    [note] = [c for c in chunks if isinstance(c.data, dict) and c.data.get("type") == "compaction"]
    assert note.data == {**note.data, "restore_map": False, "flagged": True}
    assert "WITHOUT a restore map" in note.content
    assert "[Conversation Summary]" in router.seen[0][1].content


def test_a_failed_map_call_also_falls_back():
    class Boom(MapRouter):
        def complete(self, history, tools, state):
            if "restore map" in history.turns[-1].content:
                raise RuntimeError("model down")
            return super().complete(history, tools, state)
    router = Boom("")
    chunks = run(router, long_history())
    assert any(isinstance(c.data, dict) and c.data.get("flagged") for c in chunks)


def test_short_history_is_left_alone():
    router = MapRouter(GOOD_MAP)
    h = History(system="sys")
    h.add_user("hi")
    chunks = run(router, h, compact_at=10_000)
    assert router.map_requests == 0
    assert not any(isinstance(c.data, dict) and c.data.get("type") == "compaction" for c in chunks)


def test_parse_requires_every_section():
    assert compaction.parse_restore_map(GOOD_MAP)["goal"] == "goal filled"
    missing = GOOD_MAP.replace("## Open questions\nopen_questions filled", "")
    assert compaction.parse_restore_map(missing) is None
    assert compaction.parse_restore_map(compaction.map_request()) is None, "an unfilled template is invalid"


def test_tail_never_starts_with_orphaned_tool_results():
    turns = [UserMessage("q"), AssistantMessage("", [ToolCall("a", "x", {})]), ToolResults([ToolResult("a", "x", "r")]),
             AssistantMessage("", [ToolCall("b", "x", {})]), ToolResults([ToolResult("b", "x", "r")])]
    assert compaction._tail_start(turns, 1) == 3


def test_reminder_matches_the_loop_label():
    assert compaction.REMINDER == _REMINDER_NOTE
