"""Layered guidance appended to worker prompts (plan task B11)."""
import specs.runtime as rt


def _no_palace(monkeypatch, lessons=None):
    import coordination.palace as palace
    monkeypatch.setattr(palace, "_member_recall", lambda *a, **k: lessons or {})
    monkeypatch.setattr(rt, "_lessons_off_until", 0.0)   # earlier tests may have tripped the breaker


def test_order_and_report(tmp_path, monkeypatch):
    (tmp_path / "AGENTS.md").write_text("Use tabs.", encoding="utf-8")
    _no_palace(monkeypatch, {"k1": "Run the Windows tests too."})
    import context.graphify_context as gc
    monkeypatch.setattr(gc, "graphify_context", lambda root, targets, **k: f"nodes for {targets}")
    layers = rt.guidance_layers("coder", r"fix runtime\agents\x.py", culture="Be kind.", project_root=str(tmp_path))
    assert [n for n, _ in layers] == ["culture", "project", "lessons", "code_context"]
    assert "x.py" in layers[-1][1]
    prompt, report = rt.append_layers("BASE", layers)
    assert prompt.startswith("BASE\n\n## Team culture") and [r["layer"] for r in report] == [n for n, _ in layers]


def test_layers_are_bounded(tmp_path, monkeypatch):
    (tmp_path / "AGENTS.md").write_text("x" * 50_000, encoding="utf-8")
    _no_palace(monkeypatch)
    layers = dict(rt.guidance_layers("coder", "task", project_root=str(tmp_path)))
    assert len(layers["project"]) < rt.LAYER_BUDGETS["project"] * 4 + 100


def test_failing_sources_are_skipped(monkeypatch):
    import coordination.palace as palace

    def boom(*a, **k):
        raise ConnectionError("palace down")
    monkeypatch.setattr(palace, "_member_recall", boom)
    monkeypatch.delenv("MEMEX_PROJECT_ROOT", raising=False)
    assert rt.guidance_layers("coder", "task") == []


def test_slow_empty_palace_pauses_lessons(monkeypatch):
    import time
    import coordination.palace as palace
    calls = []

    def slow(*a, **k):
        calls.append(1)
        time.sleep(1.1)
        return {}
    monkeypatch.setattr(palace, "_member_recall", slow)
    monkeypatch.setattr(rt, "_lessons_off_until", 0.0)
    monkeypatch.delenv("MEMEX_PROJECT_ROOT", raising=False)
    rt.guidance_layers("coder", "a")
    rt.guidance_layers("coder", "b")
    assert len(calls) == 1
