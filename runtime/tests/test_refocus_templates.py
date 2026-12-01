"""Lint + snapshot for the refocus and restore-map templates (agent-platform plan, B6).

Delivery (E1/E2) must prefix both with dev_harness.loop._REMINDER_NOTE so they are never mistaken for the user.
"""
import re
from pathlib import Path

import pytest

PROMPTS = Path(__file__).resolve().parents[1] / "agents" / "prompts"

REFOCUS_SECTIONS = ["Outcome", "Does this move it", "Unchecked conclusions"]
RESTORE_SECTIONS = [
    "Goal (user's words)",
    "Active work items",
    "Decisions and reasons",
    "Open questions",
    "Files read",
    "Files only referenced (not read)",
    "Next step",
]
RESTORE_FIELDS = {"goal", "work_items", "decisions", "open_questions", "files_read", "files_referenced", "next_step"}


def _headings(text: str) -> list[str]:
    return [re.sub(r"^\d+\.\s*", "", h).strip() for h in re.findall(r"^## (.+)$", text, re.M)]


def _read(name: str) -> str:
    return (PROMPTS / name).read_text(encoding="utf-8")


def test_refocus_has_three_questions_in_order():
    assert _headings(_read("refocus.md")) == REFOCUS_SECTIONS


def test_restore_map_has_all_sections_in_order():
    assert _headings(_read("restore_map.md")) == RESTORE_SECTIONS


def test_restore_map_placeholders_fill():
    text = _read("restore_map.md")
    assert set(re.findall(r"\{(\w+)\}", text)) == RESTORE_FIELDS
    filled = text.format(**{k: f"<{k}>" for k in RESTORE_FIELDS})
    assert "{" not in filled


@pytest.mark.parametrize("name", ["refocus.md", "restore_map.md"])
def test_templates_document_reminder_label(name):
    assert "_REMINDER_NOTE" in _read(name).splitlines()[0]


@pytest.mark.parametrize("name", ["refocus.md", "restore_map.md"])
def test_delivered_text_starts_with_automated_label(name):
    loop = pytest.importorskip("dev_harness.loop")
    delivered = loop._REMINDER_NOTE + _read(name)
    assert delivered.startswith("[Automated reminder from Memex, not from the user.]")
