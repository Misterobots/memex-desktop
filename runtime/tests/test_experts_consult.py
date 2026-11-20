"""G2: consult_expert round trip, clarifying questions capped at 2, the per-run cap, and EVIDENCE citations."""
from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

import specs.runtime as rt
from coordination import experts
from modules.registry import ModuleRegistry
from specs import SpecRegistry

REPO = Path(__file__).resolve().parents[2]
ANSWER = ("ASSESSMENT: VAT applies at 20%.\nGUIDANCE: Charge VAT on the invoice.\nREFERENCES: docs/vat.md\n"
          "RISKS: reverse charge for EU business customers\nCONFIDENCE: High\nOUTSIDE MY DOMAIN: none")


def expert_yaml(cap=10):
    return ("spec: agent/1\nid: tax\nversion: 1.0.0\nname: Tax expert\nkind: expert\nrole: tax\n"
            f"expert:\n  domain: tax\n  charter: Answer tax questions with sources.\n  max_consults_per_run: {cap}\n"
            "tools:\n  allow: [read_file, grep]\n")


@pytest.fixture
def reg(tmp_path, monkeypatch):
    monkeypatch.setattr(experts, "knowledge_context", lambda *a, **k: "")  # G3 context is tested on its own
    def make(cap=10, team_cap=None):
        user = tmp_path / "user"
        (user / "agents").mkdir(parents=True, exist_ok=True)
        (user / "agents" / "tax.yaml").write_text(expert_yaml(cap), encoding="utf-8")
        if team_cap is not None:
            (user / "teams").mkdir(exist_ok=True)
            (user / "teams" / "code.yaml").write_text(
                "spec: team/1\nid: code\nversion: 1.0.0\nname: Code\nextends: core:code\nbase_version: 1.0.0\n"
                f"loop:\n  kind: single\n  params:\n    max_consults: {team_cap}\n", encoding="utf-8")
        r = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=user, context=rt._context())
        monkeypatch.setattr(rt, "_registry", r)
        return r
    return make


class Session:
    run_mode = "code"


class Expert:
    """A scripted expert: replies in order, and records what it was sent and its warm history."""

    def __init__(self, *replies):
        self.replies, self.sent, self.history_lens = list(replies), [], []

    async def __call__(self, ref, spec, system, past, message):
        assert "## How you answer" in system and "Tax expert" in system
        self.sent.append(message)
        self.history_lens.append(len(past))
        return self.replies.pop(0) if self.replies else ANSWER


def run(coro):
    return asyncio.run(coro)


def test_round_trip_returns_a_parsed_block_with_a_consult_id(reg):
    reg()
    s, ex, events = Session(), Expert(ANSWER), []
    out = run(experts.consult(s, "w1", {"expert": "tax", "question": "Is VAT due?", "context_refs": ["invoice.py"]},
                              ex, publish=events.append))
    cid = experts.CONSULT_ID.search(out).group(0)
    assert "ASSESSMENT: VAT applies at 20%." in out and "CONFIDENCE: high" in out and f"Cite {cid}" in out
    assert "invoice.py" in ex.sent[0]
    c = s.expert_ledger.consults[cid]
    assert c.status == "answered" and c.block["REFERENCES"] == "docs/vat.md"
    assert [e["status"] for e in events] == ["asked", "answered"]
    run(experts.consult(s, "w1", {"expert": "Tax", "question": "And for EU customers?"}, ex))
    assert ex.history_lens == [0, 2], "the expert stays warm for the run"


def test_clarifying_questions_are_capped_at_two(reg):
    reg()
    s = Session()
    ex = Expert("CLARIFY: Which country?", "CLARIFY: B2B or B2C?", "CLARIFY: What year?", ANSWER)
    first = run(experts.consult(s, "w1", {"expert": "tax", "question": "Is VAT due?"}, ex))
    cid = experts.CONSULT_ID.search(first).group(0)
    assert "Which country?" in first and "1 of 2" in first
    second = run(experts.consult(s, "w1", {"consult_id": cid, "answer": "UK"}, ex))
    assert "B2B or B2C?" in second and "2 of 2" in second
    third = run(experts.consult(s, "w1", {"consult_id": cid, "answer": "B2C"}, ex))
    assert "ASSESSMENT:" in third, "a third clarification is not relayed"
    assert ex.sent[-1] == experts.ANSWER_NOW
    assert s.expert_ledger.consults[cid].clarifications == 2
    assert "isn't waiting" in run(experts.consult(s, "w1", {"consult_id": cid, "answer": "x"}, ex))
    assert "no consult" in run(experts.consult(s, "w2", {"consult_id": cid, "answer": "x"}, ex))


def test_the_consult_cap_is_enforced_without_running_the_expert(reg):
    reg(cap=1)
    s, ex = Session(), Expert()
    run(experts.consult(s, "w1", {"expert": "tax", "question": "q1"}, ex))
    out = run(experts.consult(s, "w2", {"expert": "tax", "question": "q2"}, ex))
    assert "cap" in out and "1 of 1" in out and len(ex.sent) == 1


def test_the_team_cap_applies_when_lower(reg):
    reg(cap=10, team_cap=0)
    ex = Expert()
    assert "0 of 0" in run(experts.consult(Session(), "w1", {"expert": "tax", "question": "q"}, ex))
    assert ex.sent == []


def test_a_malformed_answer_gets_one_reformat_then_fails(reg):
    reg()
    s = Session()
    ok = run(experts.consult(s, "w1", {"expert": "tax", "question": "q"}, Expert("It's probably fine.", ANSWER)))
    assert "ASSESSMENT:" in ok
    bad = run(experts.consult(s, "w1", {"expert": "tax", "question": "q"}, Expert("meh", "CONFIDENCE: very")))
    assert bad.startswith("Error:") and "ASSESSMENT" in bad
    assert "Available experts: tax (user:tax)" in run(experts.consult(s, "w1", {"expert": "law", "question": "q"}, Expert()))


def test_evidence_must_cite_the_callers_consults(reg):
    reg()
    s = Session()
    out = run(experts.consult(s, "w1", {"expert": "tax", "question": "q"}, Expert()))
    cid = experts.CONSULT_ID.search(out).group(0)
    led = s.expert_ledger
    assert experts.evidence_problems({"EVIDENCE": f"pytest -k vat; {cid}"}, led, "w1") == []
    assert "doesn't cite" in experts.evidence_problems({"EVIDENCE": "pytest -k vat"}, led, "w1")[0]
    assert "don't exist" in experts.evidence_problems({"EVIDENCE": f"{cid} consult-deadbeef"}, led, "w1")[0]
    assert "another worker" in experts.evidence_problems({"EVIDENCE": cid}, led, "w2")[0]
    assert experts.evidence_problems({"EVIDENCE": "pytest"}, led, "w2") == []


def test_parse_block_requires_assessment_guidance_and_a_valid_confidence():
    assert experts.parse_block(ANSWER)[0]["CONFIDENCE"] == "high"
    assert experts.parse_block("ASSESSMENT: a\nGUIDANCE: b\nCONFIDENCE: sure")[1] == ["CONFIDENCE"]
    block, missing = experts.parse_block("**ASSESSMENT:** a\n- GUIDANCE: b\nCONFIDENCE: low")
    assert missing == [] and block["RISKS"] == "none"
    assert experts.clarifying_question("CLARIFY: which?") == "which?"
    assert experts.clarifying_question(ANSWER + "\nCLARIFY: x") is None
