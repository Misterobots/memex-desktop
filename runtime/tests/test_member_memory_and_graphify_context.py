"""D1 member-scope memory in palace.py and D3 graphify_context. The MemPalace HTTP service is faked in-process."""
import json
import os
import sys
from urllib.parse import unquote

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

from coordination import palace  # noqa: E402
from context import graphify_context as gc  # noqa: E402


class FakePalace:
    """Minimal stand-in for /v1/team/* keyed by path segment."""

    def __init__(self):
        self.scopes: dict[str, dict[str, str]] = {}

    class Resp:
        def __init__(self, code, body):
            self.status_code, self._b, self.text = code, body, json.dumps(body)

        def json(self):
            return self._b

    @staticmethod
    def _seg(url):
        return url.split("/v1/team/", 1)[1].split("/")

    def post(self, url, json=None, **kw):
        seg = self._seg(url)
        if len(seg) == 2 and seg[1] == "search":
            rows = self.scopes.get(seg[0], {})
            q = json["query"].lower()
            ranked = sorted(rows.items(), key=lambda kv: q not in kv[1].lower())
            return self.Resp(200, [{"key": k, "value": v} for k, v in ranked][: json["limit"]])
        self.scopes.setdefault(seg[0], {})[json["key"]] = json["value"]
        return self.Resp(200, {})

    def get(self, url, **kw):
        rows = self.scopes.get(self._seg(url)[0], {})
        return self.Resp(200, [{"key": k, "value": v} for k, v in rows.items()])

    def delete(self, url, **kw):
        seg = self._seg(url)
        if len(seg) == 1:
            self.scopes.pop(seg[0], None)
        else:
            self.scopes.get(seg[0], {}).pop(unquote("/".join(seg[1:])), None)
        return self.Resp(200, {})


@pytest.fixture
def fake(monkeypatch):
    f = FakePalace()
    monkeypatch.setattr(palace.requests, "post", f.post)
    monkeypatch.setattr(palace.requests, "get", f.get)
    monkeypatch.setattr(palace.requests, "delete", f.delete)
    monkeypatch.setattr(palace, "memory_headers", lambda: {})
    return f


# --- D1 ---------------------------------------------------------------------------------------------------------

def test_namespace_shape():
    assert palace.member_namespace("core:coder") == "agent/core:coder"
    assert palace.member_namespace("core:coder", "p1") == "agent/core:coder/project/p1"
    with pytest.raises(ValueError):
        palace.member_namespace("")


def test_scope_isolation_team_member_project(fake):
    palace._team_store("coord-1", "k", "team-value")
    palace._member_store("core:coder", "k", "member-value")
    palace._member_store("core:coder", "k", "project-value", project_id="p1")
    palace._member_store("core:reviewer", "k", "other-member")
    assert palace._team_recall("coord-1") == {"k": "team-value"}
    assert palace._member_recall("core:coder") == {"k": "member-value"}
    assert palace._member_recall("core:coder", project_id="p1") == {"k": "project-value"}
    assert palace._member_recall("core:coder", project_id="p2") == {}
    assert palace._member_recall("core:reviewer") == {"k": "other-member"}
    # scope ids are single path segments, never colliding with a plain coordination id
    assert all("/" not in s for s in fake.scopes)
    assert all(s.startswith(("agent__", "coord-")) for s in fake.scopes)


def test_forget_key_and_namespace(fake):
    palace._member_store("core:coder", "a", "1")
    palace._member_store("core:coder", "b", "2")
    palace._member_store("core:coder", "a", "1", project_id="p1")
    assert palace._member_forget("core:coder", "a")
    assert palace._member_recall("core:coder") == {"b": "2"}
    assert palace._member_recall("core:coder", project_id="p1") == {"a": "1"}
    assert palace._member_forget("core:coder")
    assert palace._member_recall("core:coder") == {}


def test_recall_budget_truncates(fake):
    for i in range(10):
        palace._member_store("core:coder", f"k{i}", "x" * 100)
    got = palace._member_recall("core:coder", budget_tokens=50)  # 200 chars
    assert sum(len(k) + len(v) for k, v in got.items()) <= 201
    assert 0 < len(got) < 10
    assert next(iter(got)) == "k9"  # newest first
    one = palace._member_recall("core:coder", budget_tokens=10)
    assert len(one) == 1 and next(iter(one.values())).endswith("…")
    assert palace._member_recall("core:coder", budget_tokens=0) == {}


def test_recall_query_ranks_relevant_first(fake):
    palace._member_store("core:coder", "a", "use tabs")
    palace._member_store("core:coder", "b", "always run pytest before done")
    assert list(palace._member_recall("core:coder", query="pytest"))[0] == "b"


def test_service_down_degrades(monkeypatch):
    def boom(*a, **k):
        raise ConnectionError("down")
    for n in ("post", "get", "delete"):
        monkeypatch.setattr(palace.requests, n, boom)
    assert palace._member_store("core:coder", "k", "v") is False
    assert palace._member_recall("core:coder") == {}
    assert palace._member_forget("core:coder", "k") is False


# --- D3 ---------------------------------------------------------------------------------------------------------

GRAPH = {
    "nodes": [
        {"id": "a", "label": "Orchestrator", "source_file": "runtime/agents/orchestrator.py"},
        {"id": "b", "label": "run_team()", "source_file": "runtime/agents/orchestrator.py"},
        {"id": "c", "label": "Palace", "source_file": "runtime/agents/coordination/palace.py"},
        {"id": "d", "label": "Button", "source_file": "src/Button.tsx"},
    ],
    "links": [
        {"source": "a", "target": "b", "relation": "contains"},
        {"source": "b", "target": "c", "relation": "calls"},
        {"source": "d", "target": "a", "relation": "references"},
    ],
}


@pytest.fixture
def repo(tmp_path):
    out = tmp_path / "graphify-out"
    out.mkdir()
    (out / "graph.json").write_text(json.dumps(GRAPH), encoding="utf-8")
    return str(tmp_path)


def test_fixture_graph_subgraph(repo):
    text = gc.graphify_context(repo, ["runtime/agents/orchestrator.py"], "project")
    assert "Orchestrator" in text and "run_team()" in text
    assert "contains -> run_team()" in text
    assert "calls -> Palace (runtime/agents/coordination/palace.py)" in text
    assert "references -> Orchestrator" in text  # inbound edge from a non-seed node
    assert "Button" in text


def test_concept_target_and_glob_scope(repo):
    text = gc.graphify_context(repo, ["orchestrator"], "runtime/agents/**")
    assert "Orchestrator" in text
    assert "Button" not in text  # outside the glob


def test_scope_none_and_no_targets(repo):
    assert gc.graphify_context(repo, ["orchestrator"], "none") == ""
    assert gc.graphify_context(repo, ["orchestrator"], None) == ""
    assert gc.graphify_context(repo, [], "project") == ""


def test_no_match_note(repo):
    assert "No nodes matched" in gc.graphify_context(repo, ["zzz-nothing"], "project")


def test_budget_cap(tmp_path):
    nodes = [{"id": "hub", "label": "Hub", "source_file": "hub.py"}]
    links = []
    for i in range(200):
        nodes.append({"id": f"n{i}", "label": f"function_number_{i}", "source_file": f"m{i}.py"})
        links.append({"source": "hub", "target": f"n{i}", "relation": "calls"})
    (tmp_path / "graphify-out").mkdir()
    (tmp_path / "graphify-out" / "graph.json").write_text(json.dumps({"nodes": nodes, "links": links}))
    text = gc.graphify_context(str(tmp_path), ["hub.py"], "project", budget_tokens=100)
    assert 0 < len(text) <= 400
    assert text.rstrip().endswith("(truncated)")


def test_missing_graph_degrades(tmp_path):
    assert gc.graphify_context(str(tmp_path), ["x.py"], "project") == gc.NO_GRAPH_NOTE
    (tmp_path / "graphify-out").mkdir()
    (tmp_path / "graphify-out" / "graph.json").write_text("{not json")
    assert "No code graph available" in gc.graphify_context(str(tmp_path), ["x.py"], "project")


def test_schedule_update_background(monkeypatch, tmp_path):
    calls = []

    class P:
        def poll(self):
            return None

    monkeypatch.setattr(gc.shutil, "which", lambda n: "graphify")
    monkeypatch.setattr(gc.subprocess, "Popen", lambda *a, **k: calls.append((a, k)) or P())
    gc._running.clear()
    assert gc.schedule_graphify_update(str(tmp_path)) is not None
    assert gc.schedule_graphify_update(str(tmp_path)) is None  # already running, debounced
    assert calls[0][0][0] == ["graphify", "update", "."]
    monkeypatch.setattr(gc.shutil, "which", lambda n: None)
    gc._running.clear()
    assert gc.schedule_graphify_update(str(tmp_path)) is None
