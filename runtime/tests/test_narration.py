"""The coordinator's conversational check-ins (coordination/narration.py)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

import pytest

from coordination import narration


def test_gist_takes_the_first_real_sentence_without_markdown():
    out = "## Findings\n\n- **Engine:** It is a custom C++ engine. It also uses Lua.\n"
    assert narration.gist(out) == "Engine: It is a custom C++ engine."


def test_gist_is_empty_for_output_with_no_prose():
    assert narration.gist("```\ncode\n```\n|a|b|") == ""


def test_worker_finished_says_what_it_found_and_how_many_are_in():
    text = narration.worker_finished("Shannon", "researcher", "It uses .bntx textures.", 1, 4)
    assert text == "**Shannon** (researcher) is done: It uses .bntx textures. 1 of 4 finished."
    last = narration.worker_finished("Codd", "analyst", "", 4, 4)
    assert last == "**Codd** (analyst) is done. That's all 4 in."


def test_worker_failed_carries_on():
    text = narration.worker_failed("Minsky", "researcher", "timed out", 2, 4)
    assert "didn't make it: timed out" in text and "2 of 4" in text


def test_opening_and_plan_event():
    research = [{"role": "researcher", "task": "a"}, {"role": "analyst", "task": "b"}]
    assert "2 research tasks running in parallel" in narration.opening("Port it", research, [])
    ev = narration.plan_event("Port it", research, [{"role": "coder", "task": "c"}])
    assert ev["type"] == "swarm_plan"
    assert [t["phase"] for t in ev["tasks"]] == ["research", "research", "implementation"]


def test_stream_in_thread_yields_tokens_then_the_result():
    def write(*, on_token, words):
        for w in words:
            on_token(w)
        return "".join(words)

    got = list(narration.stream_in_thread(write, words=["Hel", "lo"]))
    assert got == [("token", "Hel"), ("token", "lo"), ("result", "Hello")]


def test_stream_in_thread_raises_the_writers_error():
    def boom(*, on_token):
        raise ValueError("no model")

    with pytest.raises(ValueError):
        list(narration.stream_in_thread(boom))


def test_opening_skips_a_summary_that_repeats_the_request():
    req = "Please decompile then recompile the NUP file"
    text = narration.opening(req, [{"role": "researcher", "task": "x"}], [], user_input=req)
    assert text == "I'm starting with one research task and I'll tell you what it finds."


def test_worker_failed_drops_the_error_prefix():
    text = narration.worker_failed(
        "Shannon", "researcher",
        "ERROR: Worker (researcher) produced no output - the model call returned no text.", 1, 1)
    assert text.startswith("**Shannon** (researcher) didn't make it: produced no output")


def test_after_synthesis_is_truthful_when_nothing_came_back():
    assert narration.after_synthesis(research_ok=0, research_total=1, confidence=0.0, building=False).startswith(
        "None of the research came back")
    assert narration.after_synthesis(research_ok=2, research_total=2, confidence=0.9, building=True) == (
        "The research is in. Starting the build now.")
    assert "1 of 2 research tasks came back" in narration.after_synthesis(
        research_ok=1, research_total=2, confidence=0.9, building=False)
