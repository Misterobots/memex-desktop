"""Worker return block: parsing, the one-time re-prompt, and the synthesis cap (plan task B2)."""
import asyncio
from types import SimpleNamespace

import pytest

from coordination import devharness_worker as dw
from coordination.synthesizer import UNVERIFIED_CAP, cap_for_unverified
from prompts.role_contracts import parse_return_block, is_blocked

FULL = """Did the thing.

CHANGED: a.py — fixed the bug
EVIDENCE: call_12 pytest 4 passed
NOT CHECKED: none
UNCERTAINTY: none
NEXT: none"""


def test_parses_complete_block():
    b = parse_return_block(FULL)
    assert b["CHANGED"].startswith("a.py") and b["EVIDENCE"] == "call_12 pytest 4 passed"


def test_bold_and_bulleted_labels_and_multiline_values():
    text = "- **CHANGED:** a.py\n  and b.py\n- **EVIDENCE:** x\n- **NOT CHECKED:** y\n- **UNCERTAINTY:** z\n- **NEXT:** none"
    b = parse_return_block(text)
    assert b is not None and "b.py" in b["CHANGED"]


def test_missing_field_is_none():
    assert parse_return_block(FULL.replace("UNCERTAINTY: none\n", "")) is None
    assert parse_return_block("just prose") is None


def test_later_block_wins():
    b = parse_return_block(FULL + "\n\nCHANGED: c.py\nEVIDENCE: e\nNOT CHECKED: n\nUNCERTAINTY: u\nNEXT: none")
    assert b["CHANGED"] == "c.py"


def test_verdict_line_is_not_swallowed_into_next():
    b = parse_return_block(FULL + "\nVERDICT: PASS")
    assert b["NEXT"] == "none"


def test_blocked_decision_is_extracted():
    b = parse_return_block(FULL.replace("NEXT: none", "NEXT: BLOCKED: needs approval to install ffmpeg"))
    assert is_blocked(b) == "needs approval to install ffmpeg"
    assert is_blocked(parse_return_block(FULL)) is None


def test_unverified_caps_confidence_and_surfaces_gaps():
    conf, gaps = cap_for_unverified(FULL.replace("NOT CHECKED: none", "NOT CHECKED: windows path"), 0.97)
    assert conf == UNVERIFIED_CAP and gaps == ["Not Checked: windows path"]


def test_all_none_leaves_confidence_alone():
    assert cap_for_unverified(FULL, 0.97) == (0.97, [])


# ── the re-prompt fires once ──────────────────────────────────────────────────

class _Chunk(SimpleNamespace):
    pass


def _fake_harness(replies, seen_histories):
    class FakeHarness:
        def __init__(self, max_iterations, **_kw):
            pass

        async def run(self, history, tool_defs, executor, router):
            seen_histories.append([getattr(t, "content", None) for t in history.turns])
            text = replies.pop(0)
            history.add_assistant(text)
            yield _Chunk(type="content", content=text, data=None)
    return FakeHarness


@pytest.mark.parametrize("replies,expected_passes", [
    ([FULL], 1),                                   # complete first time: no re-prompt
    (["prose only", FULL.split("\n\n", 1)[1]], 2),  # missing, then supplied
    (["prose only", "still prose"], 2),             # never supplied: exactly one re-prompt
])
def test_reprompt_exactly_once(monkeypatch, replies, expected_passes):
    import dev_harness.loop as loop_mod
    import providers.coordination_client as cc
    seen, events = [], []
    monkeypatch.setattr(loop_mod, "DevHarness", _fake_harness(list(replies), seen))
    monkeypatch.setattr(cc, "devharness_provider", lambda *a, **k: object())

    class Q:
        def put_nowait(self, d):
            events.append(d)

    summary = asyncio.run(dw._run_async("s", Q(), "coder", "sys", "m", [], "do it"))
    assert len(seen) == expected_passes
    reminders = [t for t in seen[-1] if isinstance(t, str) and "missing its closing block" in t]
    assert len(reminders) == (1 if expected_passes == 2 else 0)
    block_events = [e for e in events if e.get("type") == "return_block"]
    assert len(block_events) == 1
    assert block_events[0]["structured"] is (parse_return_block(summary) is not None)


def test_reminder_label_matches_harness_label():
    from dev_harness.loop import _REMINDER_NOTE
    from prompts.role_contracts import AUTOMATED_REMINDER
    assert AUTOMATED_REMINDER == _REMINDER_NOTE


def test_reprompt_runs_without_verifier_and_short_cap(monkeypatch):
    """2026-11-21: the block-only reply was judged against the whole task, rejected,
    and the Collective worker redid its research for 16 turns instead of finishing."""
    import dev_harness.loop as loop_mod
    import providers.coordination_client as cc
    seen, configs = [], []
    Fake = _fake_harness(["prose only", FULL.split("\n\n", 1)[1]], seen)

    class Recording(Fake):
        def __init__(self, max_iterations, **kw):
            configs.append({"max_iterations": max_iterations, **kw})

    monkeypatch.setattr(loop_mod, "DevHarness", Recording)
    monkeypatch.setattr(cc, "devharness_provider", lambda *a, **k: object())

    class Q:
        def put_nowait(self, d):
            pass

    asyncio.run(dw._run_async("s", Q(), "researcher", "sys", "m", [], "do it"))
    assert len(configs) == 2
    assert configs[0].get("review", True) is True
    assert configs[1]["review"] is False
    assert configs[1]["max_iterations"] <= 2


def test_harness_review_flag_disables_router_review():
    from dev_harness.loop import DevHarness
    assert DevHarness().review is True
    assert DevHarness(review=False).review is False
