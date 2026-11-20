"""I3: consulting an expert outside a run (memex_consult_expert), with the G2 protocol and no tools."""
from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import specs.runtime as rt
from coordination import experts, experts_routes
from modules.registry import ModuleRegistry
from specs import SpecRegistry

REPO = Path(__file__).resolve().parents[2]
H = {"X-authentik-uid": "alice"}
EXPERT = ("spec: agent/1\nid: tax\nversion: 1.0.0\nname: Tax expert\nkind: expert\nrole: tax\n"
          "expert:\n  domain: tax\n  charter: Answer tax questions.\n  max_consults_per_run: 2\n"
          "tools:\n  allow: [read_file]\n")
ADVICE = {"assessment": "VAT applies.", "guidance": "Charge VAT.", "references": "notice 700", "risks": "none",
          "confidence": "high", "outside_my_domain": "none"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    user = tmp_path / "user"
    (user / "agents").mkdir(parents=True)
    (user / "agents" / "tax.yaml").write_text(EXPERT, encoding="utf-8")
    monkeypatch.setattr(rt, "_registry", SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"),
                                                      user_dir=user, context=rt._context()))
    monkeypatch.setattr(experts, "knowledge_context", lambda *a, **k: "")
    monkeypatch.setattr(experts_routes, "_sessions", {})
    replies = []
    monkeypatch.setattr(experts_routes, "_structured", lambda system, instruction: replies.pop(0) if replies else ADVICE)
    app = FastAPI()
    app.include_router(experts_routes.router)
    return TestClient(app), replies


def test_lists_experts_and_answers_a_consult(client):
    c, _ = client
    assert c.get("/api/v1/experts", headers=H).json()["experts"][0] == {
        "ref": "user:tax", "name": "Tax expert", "domain": "tax", "charter": "Answer tax questions."}
    out = c.post("/api/v1/experts/consult", json={"expert": "tax", "question": "Is VAT due?"}, headers=H).json()
    assert out["status"] == "answered" and out["block"]["GUIDANCE"] == "Charge VAT." and "ASSESSMENT: VAT applies." in out["result"]


def test_clarifying_question_round_trip(client):
    c, replies = client
    replies.append({"clarify": "Which country?"})
    first = c.post("/api/v1/experts/consult", json={"expert": "tax", "question": "Is VAT due?"}, headers=H).json()
    assert first["status"] == "clarifying" and "Which country?" in first["result"]
    second = c.post("/api/v1/experts/consult", json={"consult_id": first["consult_id"], "answer": "UK"}, headers=H).json()
    assert second["status"] == "answered"


def test_the_cap_holds_across_calls_and_owners_are_separate(client):
    c, _ = client
    for _ in range(2):
        c.post("/api/v1/experts/consult", json={"expert": "tax", "question": "q"}, headers=H)
    refused = c.post("/api/v1/experts/consult", json={"expert": "tax", "question": "q"}, headers=H).json()
    assert refused["status"] == "refused" and "cap" in refused["result"]
    bob = c.post("/api/v1/experts/consult", json={"expert": "tax", "question": "q"}, headers={"X-authentik-uid": "bob"}).json()
    assert bob["status"] == "answered"
    assert c.post("/api/v1/experts/consult", json={"expert": "tax", "question": "q"}).status_code == 401
