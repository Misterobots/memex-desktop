"""D4: curate lessons (edit, pin, retire, delete, restore) and promote them to team culture or project guidance."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import specs.runtime as rt
from coordination import lessons, palace
from coordination.lessons_routes import router
from modules.registry import ModuleRegistry
from specs import SpecRegistry

REPO = Path(__file__).resolve().parents[2]
H = {"X-authentik-uid": "alice"}


class Palace:
    def __init__(self):
        self.rows: dict[str, list[dict]] = {}

    def store(self, ref, key, value, project_id=None, author=None):
        self.rows[ref] = [r for r in self.rows.get(ref, []) if r["key"] != key] + [{"key": key, "value": value}]
        return True

    def forget(self, ref, key=None, project_id=None):
        before = len(self.rows.get(ref, []))
        self.rows[ref] = [r for r in self.rows.get(ref, []) if r["key"] != key]
        return len(self.rows[ref]) < before

    def list_all(self, role):
        ref = lessons.agent_ref(role)
        return [{"key": r["key"], **lessons.parse(r["value"])} for r in reversed(self.rows.get(ref, []))]

    def recall(self, ref, project_id=None, query=None, budget_tokens=600, limit=20):
        return {r["key"]: r["value"] for r in self.rows.get(ref, [])}


@pytest.fixture
def env(tmp_path, monkeypatch):
    p = Palace()
    monkeypatch.setattr(palace, "_member_store", p.store)
    monkeypatch.setattr(palace, "_member_forget", p.forget)
    monkeypatch.setattr(palace, "_member_recall", p.recall)
    monkeypatch.setattr(lessons, "list_all", p.list_all)
    monkeypatch.setattr(rt, "_lessons_off_until", 0.0)
    reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=tmp_path / "user",
                       context=rt._context())
    monkeypatch.setattr(rt, "_registry", reg)
    app = FastAPI()
    app.include_router(router)
    for text in ("Run the tests before claiming done.", "Post the form to /login, not /auth."):
        lessons.record("coder", lessons.make("verifier_fail", "login", text), search=lambda r, t: [], store=p.store)
    keys = [r["key"] for r in p.list_all("coder")]
    return TestClient(app), p, keys, tmp_path


def test_list_edit_and_pin(env):
    c, p, keys, _ = env
    got = c.get("/api/v1/lessons/coder", headers=H).json()
    assert got["agent_ref"] == "core:coder" and len(got["lessons"]) == 2
    r = c.patch(f"/api/v1/lessons/coder/{keys[0]}", json={"lesson": "  Post  to /login.  ", "pinned": True}, headers=H)
    assert r.status_code == 200 and r.json()["lesson"] == "Post to /login." and r.json()["pinned"] is True
    assert c.patch(f"/api/v1/lessons/coder/{keys[0]}", json={"lesson": " "}, headers=H).status_code == 400
    assert c.patch("/api/v1/lessons/coder/lesson:nope", json={"pinned": True}, headers=H).status_code == 404


def test_a_retired_lesson_is_no_longer_recalled_and_pinned_comes_first(env):
    c, p, keys, _ = env
    c.patch(f"/api/v1/lessons/coder/{keys[0]}", json={"retired": True}, headers=H)
    text = dict(rt.guidance_layers("coder", "fix login"))["lessons"]
    retired = p.list_all("coder")[0]["lesson"]
    assert retired not in text and "Run the tests" in text
    c.patch(f"/api/v1/lessons/coder/{keys[0]}", json={"retired": False}, headers=H)
    c.patch(f"/api/v1/lessons/coder/{keys[1]}", json={"pinned": True}, headers=H)
    text = dict(rt.guidance_layers("coder", "fix login"))["lessons"]
    pinned = next(r["lesson"] for r in p.list_all("coder") if r["key"] == keys[1])
    assert text.index(pinned) < text.index(retired)


def test_delete_returns_the_lesson_and_restore_undoes_it(env):
    c, p, keys, _ = env
    gone = c.delete(f"/api/v1/lessons/coder/{keys[0]}", headers=H).json()["deleted"]
    assert len(p.list_all("coder")) == 1
    assert c.post("/api/v1/lessons/coder/restore", json={"lesson": gone}, headers=H).status_code == 200
    assert {r["key"] for r in p.list_all("coder")} == set(keys)
    assert c.post("/api/v1/lessons/coder/restore", json={"lesson": {"key": "x", "lesson": "y"}}, headers=H).status_code == 400


def test_promote_to_project_reviews_first_then_appears_in_the_project_layer(env):
    c, p, keys, tmp = env
    root = tmp / "proj"
    root.mkdir()
    url = f"/api/v1/lessons/coder/{keys[0]}/promote"
    review = c.post(url, json={"target": "project", "project_root": str(root)}, headers=H).json()
    assert review["dry_run"] and review["changed"] and not (root / ".memex" / "guidance.md").exists()
    done = c.post(url, json={"target": "project", "project_root": str(root), "dry_run": False}, headers=H).json()
    assert done["after"] == (root / ".memex" / "guidance.md").read_text(encoding="utf-8")
    lesson = next(r for r in p.list_all("coder") if r["key"] == keys[0])
    project = [t for n, t in rt.guidance_layers("coder", "x", project_root=str(root)) if n == "project"]
    assert any(lesson["lesson"] in t for t in project)
    assert lesson["promoted_to"]
    again = c.post(url, json={"target": "project", "project_root": str(root)}, headers=H).json()
    assert not again["changed"], "promoting twice adds nothing"
    assert c.post(url, json={"target": "project", "project_root": str(tmp / "missing")}, headers=H).status_code == 400


def test_promote_to_team_culture_appears_in_the_culture_layer(env):
    c, p, keys, _ = env
    url = f"/api/v1/lessons/coder/{keys[1]}/promote"
    assert c.post(url, json={"target": "team"}, headers=H).status_code == 400
    r = c.post(url, json={"target": "team", "team_ref": "core:code", "dry_run": False}, headers=H)
    assert r.status_code == 200, r.text
    lesson = next(x for x in p.list_all("coder") if x["key"] == keys[1])
    culture = dict(rt.guidance_layers("coder", "x", mode="code")).get("culture", "")
    assert lesson["lesson"] in culture
    assert lesson["lesson"] not in dict(rt.guidance_layers("coder", "x", mode="plan")).get("culture", "")


def test_a_retired_lesson_cannot_be_promoted(env):
    c, _, keys, tmp = env
    c.patch(f"/api/v1/lessons/coder/{keys[0]}", json={"retired": True}, headers=H)
    r = c.post(f"/api/v1/lessons/coder/{keys[0]}/promote", json={"target": "project", "project_root": str(tmp)}, headers=H)
    assert r.status_code == 409


def test_curate_is_pure():
    pinned = {"key": "lesson:a", "lesson": "A", "pinned": True}
    out = lessons.curate({"lesson:b": json.dumps({"lesson": "B", "retired": True}), "lesson:c": "C"}, [pinned])
    assert list(out) == ["lesson:a", "lesson:c"]
