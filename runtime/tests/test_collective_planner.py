"""Collective lens planning (2026-11-21).

A short "review and continue" request went verbatim to three generic lenses because
the planner returned no lenses and the coordinator silently fell back. These pin the
planner: Collective always asks for lenses, gives it the project material, retries a
broken reply once, and reports failure instead of returning raw-prompt lenses.
"""
import json
from types import SimpleNamespace

import pytest

import coordination.decomposer as dec


LENSES = [
    {"role": "technical", "perspective_label": "Recovery Engineering",
     "task": "Check which NVN2 files were recovered and which are still missing.",
     "lens_description": "Data recovery state"},
    {"role": "economic", "perspective_label": "Effort and Risk",
     "task": "Estimate the remaining recovery effort and the risk of data loss.",
     "lens_description": "Cost of finishing"},
]


def _client(replies, prompts):
    def chat(**kwargs):
        prompts.append(kwargs["messages"][0]["content"])
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return {"message": {"content": reply}}
    return SimpleNamespace(chat=chat)


@pytest.fixture
def plan(monkeypatch):
    def run(replies, **kwargs):
        prompts = []
        monkeypatch.setattr(dec, "coordinator_chat_client", lambda *a, **k: _client(list(replies), prompts))
        result = dec._decompose_task_perspectives(
            "I've made more progress on the project, can you review and continue?",
            "user: recover the NVN2 archive", model_name="m", host_url="http://127.0.0.1:1", **kwargs)
        return result, prompts
    return run


def test_required_mode_skips_the_multifaceted_question_and_sends_project_material(plan):
    result, prompts = plan([json.dumps({"is_multifaceted": False, "perspectives": LENSES, "summary": "s"})],
                           required=True, project_context="notes.md: 40 of 52 files recovered")
    assert result["is_multifaceted"] is True
    assert [p["perspective_label"] for p in result["perspectives"]] == ["Recovery Engineering", "Effort and Risk"]
    assert "40 of 52 files recovered" in prompts[0]
    assert "Decide whether this topic is multi-faceted" not in prompts[0]
    assert "never copy the user's message verbatim" in prompts[0]


def test_cut_off_reply_is_retried_once(plan):
    result, prompts = plan(['{"perspectives": [{"task": "unterminated',
                            json.dumps({"is_multifaceted": True, "perspectives": LENSES, "summary": "s"})],
                           required=True)
    assert len(prompts) == 2
    assert len(result["perspectives"]) == 2


def test_failure_reports_an_error_and_no_lenses(plan):
    empty = json.dumps({"is_multifaceted": False, "perspectives": [], "summary": "s"})
    result, prompts = plan([empty, empty], required=True)
    assert len(prompts) == 2
    assert result["perspectives"] == []
    assert "usable lens" in result["error"]


def test_lenses_without_a_task_are_dropped(plan):
    lenses = LENSES + [{"role": "ethical", "perspective_label": "Ethics", "task": " ", "lens_description": ""}]
    result, _ = plan([json.dumps({"is_multifaceted": True, "perspectives": lenses, "summary": "s"})], required=True)
    assert all(p["task"].strip() for p in result["perspectives"])
    assert len(result["perspectives"]) == 2


def test_orchestrator_has_no_raw_prompt_fallback():
    from pathlib import Path
    source = (Path(dec.__file__).parent / "orchestrator.py").read_text(encoding="utf-8")
    assert '"task": user_input, "lens_description"' not in source
    assert "required=True, project_context=perspective_context" in source
