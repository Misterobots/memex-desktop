"""D2: lesson capture, dedup, and how recalled lessons read in a worker prompt."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

from coordination import lessons  # noqa: E402


class FakeMemory:
    """Stores like palace._member_store; searches by plain substring ranking."""

    def __init__(self):
        self.rows: dict[str, list[dict]] = {}

    def store(self, ref, key, value, author=None):
        self.rows.setdefault(ref, [r for r in self.rows.get(ref, []) if r["key"] != key])
        self.rows[ref].append({"key": key, "value": value})
        return True

    def search(self, ref, text):
        return list(self.rows.get(ref, []))

    def kw(self):
        return {"search": self.search, "store": self.store}

    def stored(self, ref):
        return [json.loads(r["value"]) for r in self.rows.get(ref, [])]


@pytest.fixture
def mem():
    return FakeMemory()


SHAPE = {"trigger", "situation", "lesson", "evidence_ref", "confidence", "created"}


def test_run_end_writes_exactly_one_lesson_with_the_shape(mem):
    assert lessons.on_run_end("Add OAuth login", "failed", "Verifier returned VERDICT: FAIL", "coord-1", **mem.kw()) == "stored"
    [l] = mem.stored("core:coordinator")
    assert set(l) == SHAPE and l["trigger"] == "run_end" and "VERDICT: FAIL" in l["lesson"]
    assert l["evidence_ref"] == "run:coord-1"


def test_stuck_writes_one_lesson_for_the_role(mem):
    lessons.on_stuck("coder", "fix the build", {"reason": "the same test failed four times", "tweak": "read the stack trace first"}, **mem.kw())
    [l] = mem.stored("core:coder")
    assert l["trigger"] == "stuck" and "read the stack trace first" in l["lesson"]


def test_verifier_fail_writes_one_lesson_per_distinct_role(mem):
    text = "- Criterion 1: PASS\n- Criterion 2: FAIL, login form never posts\n\nVERDICT: FAIL"
    out = lessons.on_verifier_fail(["coder", "coder", "tester"], "Add OAuth", text, "coord-2", **mem.kw())
    assert out == {"core:coder": "stored", "core:tester": "stored"}
    [l] = mem.stored("core:coder")
    assert "login form never posts" in l["lesson"] and "Criterion 1" not in l["lesson"]
    assert l["confidence"] == 0.8


def test_user_correction_and_objection_resolved(mem):
    lessons.on_user_correction("coder", "use tabs, not spaces", "s1", **mem.kw())
    lessons.on_objection_resolved("coder", "dropping the column loses data", "user approved a backup first", "coord-3", **mem.kw())
    triggers = [l["trigger"] for l in mem.stored("core:coder")]
    assert triggers == ["user_correction", "objection_resolved"]


def test_a_near_duplicate_is_not_stored_twice(mem):
    lessons.on_user_correction("coder", "use tabs, not spaces", "s1", **mem.kw())
    assert lessons.on_user_correction("coder", "use tabs, not spaces!", "s2", **mem.kw()) == "duplicate"
    assert len(mem.stored("core:coder")) == 1


def test_a_service_similarity_score_also_counts_as_duplicate():
    rows = [{"key": "k", "value": json.dumps({"lesson": "something worded differently"}), "score": 0.95}]
    assert lessons.is_duplicate("a new lesson", rows)
    assert not lessons.is_duplicate("a new lesson", [{"key": "k", "value": "unrelated", "score": 0.3}])


def test_capture_never_raises_and_reports_failure():
    def boom(*a, **k):
        raise RuntimeError("palace down")
    assert lessons.record("coder", lessons.make("stuck", "t", "x"), search=boom, store=boom) == "failed"
    assert lessons.record("coder", lessons.make("stuck", "t", "x"), search=boom, store=lambda *a, **k: True) == "stored"


def test_bad_trigger_or_empty_lesson_is_rejected():
    with pytest.raises(ValueError):
        lessons.make("whenever", "s", "x")
    with pytest.raises(ValueError):
        lessons.make("stuck", "s", "   ")


def test_recalled_lessons_read_as_sentences_in_recall_order(monkeypatch):
    from specs import runtime
    recalled = {
        "lesson:verifier_fail:a": json.dumps(lessons.make("verifier_fail", "Add OAuth", "Post the form to /login, not /auth.")),
        "plain": "an older plain-text memory",
    }
    monkeypatch.setattr(runtime, "_recall_lessons", lambda role, task: (recalled, True))
    layers = dict(runtime.guidance_layers("coder", "fix login"))
    text = layers["lessons"]
    assert text.index("Post the form to /login") < text.index("an older plain-text memory")
    assert "(from verifier fail: Add OAuth)" in text and "{" not in text


def test_worker_turns_the_stuck_card_into_a_stuck_lesson(monkeypatch):
    from types import SimpleNamespace
    from coordination import devharness_worker
    calls = []
    monkeypatch.setattr(lessons, "on_stuck", lambda role, task, report: calls.append((role, report)))

    class Now:
        def __init__(self, target, args, daemon):
            self.target, self.args = target, args

        def start(self):
            self.target(*self.args)
    monkeypatch.setattr("threading.Thread", Now)
    card = SimpleNamespace(data={"clarification": {"context": "Why: the same test failed four times. 2 plan steps still open.",
                                                   "options": [{"value": "Read the stack trace first."}]}})
    devharness_worker._record_stuck_lesson("coder", "fix the build", card)
    assert calls == [("coder", {"reason": "the same test failed four times", "tweak": "Read the stack trace first."})]
    devharness_worker._record_stuck_lesson("coder", "x", SimpleNamespace(data={"clarification": {"context": "Pick one"}}))
    assert len(calls) == 1, "an ordinary clarification card is not a stuck report"
