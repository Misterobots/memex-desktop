"""G3: an expert's recall is its own, its knowledge sources load within budget, and it learns from outcomes."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

import specs.runtime as rt
from coordination import experts, lessons
from modules.registry import ModuleRegistry
from specs import SpecRegistry

REPO = Path(__file__).resolve().parents[2]


def expert_yaml(sources: str, scope: str = "project") -> str:
    return ("spec: agent/1\nid: tax\nversion: 1.0.0\nname: Tax expert\nkind: expert\nrole: tax\n"
            "expert:\n  domain: tax\n  charter: Answer tax questions with sources.\n"
            f"  knowledge_sources:\n{sources}"
            f"context:\n  graphify_scope: {scope}\n"
            "tools:\n  allow: [read_file, grep, web_fetch]\n")


@pytest.fixture
def make(tmp_path, monkeypatch):
    def build(sources: str, scope: str = "project"):
        user = tmp_path / "user"
        (user / "agents").mkdir(parents=True, exist_ok=True)
        (user / "agents" / "tax.yaml").write_text(expert_yaml(sources, scope), encoding="utf-8")
        reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=user, context=rt._context())
        monkeypatch.setattr(rt, "_registry", reg)
        return reg.agent("user:tax")
    return build


class Memory:
    def __init__(self):
        self.by_ref = {"user:tax": {"lesson:consult_outcome:a": json.dumps(lessons.make("consult_outcome", "VAT", "Ask about B2B first."))},
                       "core:coder": {"lesson:stuck:b": json.dumps(lessons.make("stuck", "x", "CODER SECRET"))},
                       "user:law": {"lesson:stuck:c": json.dumps(lessons.make("stuck", "x", "LAW SECRET"))}}
        self.asked = []

    def __call__(self, ref, query=None, budget_tokens=0, **kw):
        self.asked.append(ref)
        return self.by_ref.get(ref, {})


def test_recall_is_isolated_to_the_experts_own_namespace(make, tmp_path):
    spec = make("    - {kind: url, ref: 'https://gov.example/vat'}\n")
    mem = Memory()
    text = experts.knowledge_context("user:tax", spec, "Is VAT due?", str(tmp_path), member_recall=mem, graph=lambda *a, **k: "")
    assert mem.asked == ["user:tax"]
    assert "Ask about B2B first." in text and "SECRET" not in text
    assert "https://gov.example/vat" in text and "web_fetch" in text


def test_knowledge_sources_load_within_budget_and_stay_inside_the_project(make, tmp_path):
    root = tmp_path / "proj"
    (root / "docs").mkdir(parents=True)
    (root / "docs" / "vat.md").write_text("VAT RULES " * 2000, encoding="utf-8")
    (root / "docs" / "small.md").write_text("Small note.", encoding="utf-8")
    (tmp_path / "secret.md").write_text("OUTSIDE", encoding="utf-8")
    spec = make("    - {kind: path, ref: docs/vat.md}\n    - {kind: path, ref: docs/small.md}\n"
                "    - {kind: path, ref: ../secret.md}\n    - {kind: kb, ref: tax-handbook}\n")
    sections = experts.load_sources(spec, "VAT?", str(root), budget_tokens=500, kb_search=lambda q, limit: "KB HIT")
    joined = "\n".join(sections)
    assert len(joined) <= 500 * 4 + 400, "the sources together stay within the budget (plus skip notes)"
    assert "VAT RULES" in joined and "[…truncated]" in joined
    assert "OUTSIDE" not in joined
    assert "skipped" in joined  # what didn't fit, or was outside the project, says so


def test_graphify_scope_none_turns_off_code_context(make, tmp_path):
    called = []
    graph = lambda *a, **k: called.append(k.get("scope")) or "GRAPH"
    spec = make("    []\n".replace("    []\n", "    - {kind: url, ref: 'https://x'}\n"), scope="none")
    assert "GRAPH" not in experts.knowledge_context("user:tax", spec, "q", str(tmp_path), member_recall=Memory(), graph=graph)
    spec = make("    - {kind: url, ref: 'https://x'}\n", scope="tax/")
    assert "GRAPH" in experts.knowledge_context("user:tax", spec, "q", str(tmp_path), member_recall=Memory(), graph=graph)
    assert called == ["tax/"]


def test_the_consult_system_prompt_carries_the_experts_knowledge(make, tmp_path, monkeypatch):
    make("    - {kind: url, ref: 'https://gov.example/vat'}\n")
    monkeypatch.setattr(experts, "knowledge_context", lambda ref, spec, q, *a, **k: "## What you learned\n- KNOWN")
    seen = []

    async def run_expert(ref, spec, system, past, message):
        seen.append(system)
        return "ASSESSMENT: a\nGUIDANCE: b\nCONFIDENCE: low"

    class S:
        run_mode = "code"
    asyncio.run(experts.consult(S(), "w1", {"expert": "tax", "question": "q"}, run_expert))
    assert "KNOWN" in seen[0] and "## How you answer" in seen[0]


def test_consult_outcome_lessons_go_to_the_expert():
    stored = []
    store = lambda ref, key, value, author=None: stored.append((ref, json.loads(value))) or True
    assert lessons.on_consult_outcome("user:tax", "VAT?", "Charge VAT.", "PASS", "r1", search=lambda r, t: [], store=store) == "stored"
    assert lessons.on_consult_outcome("user:tax", "VAT?", "Skip VAT.", "FAIL", "r1", search=lambda r, t: [], store=store) == "stored"
    assert [r for r, _ in stored] == ["user:tax", "user:tax"]
    assert "held up" in stored[0][1]["lesson"] and "reconsider" in stored[1][1]["lesson"]
    assert stored[0][1]["trigger"] == "consult_outcome"
