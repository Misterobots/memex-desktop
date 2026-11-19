"""Layered guidance appended to worker prompts (plan task B11)."""
import specs.runtime as rt


def _no_palace(monkeypatch, lessons=None):
    import coordination.palace as palace
    monkeypatch.setattr(palace, "_member_recall", lambda *a, **k: lessons or {})
    monkeypatch.setattr(rt, "_lessons_off_until", 0.0)   # earlier tests may have tripped the breaker
    monkeypatch.setattr(rt, "_lessons_failures", 0)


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
    monkeypatch.setattr(rt, "_lessons_off_until", 0.0)
    monkeypatch.setattr(rt, "_lessons_failures", 0)
    assert [n for n, _ in rt.guidance_layers("coder", "task")] == ["lessons_unavailable"]


class _Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def _palace(monkeypatch, behaviour):
    """behaviour(clock) -> lessons dict, or raises. Returns (clock, calls)."""
    import time
    import coordination.palace as palace
    clock, calls = _Clock(), []
    monkeypatch.setattr(time, "monotonic", clock)
    monkeypatch.setattr(rt, "_lessons_off_until", 0.0)
    monkeypatch.setattr(rt, "_lessons_failures", 0)
    monkeypatch.delenv("MEMEX_PROJECT_ROOT", raising=False)

    def recall(*a, **k):
        calls.append(clock.t)
        return behaviour(clock)
    monkeypatch.setattr(palace, "_member_recall", recall)
    return clock, calls


def test_pause_schedule_doubles_and_caps():
    assert [rt._lessons_pause_s(n) for n in range(1, 7)] == [30, 60, 120, 240, 300, 300]


def test_unreachable_palace_backs_off_and_worker_is_told(monkeypatch):
    def down(clock):
        clock.t += 5.0          # an unreachable service: slow, then empty
        return {}
    clock, calls = _palace(monkeypatch, down)
    names = [n for n, _ in rt.guidance_layers("coder", "a")]
    assert names == ["lessons_unavailable"] and len(calls) == 1
    clock.t += 29               # inside the 30 s pause: no call, still told
    assert [n for n, _ in rt.guidance_layers("coder", "b")] == ["lessons_unavailable"] and len(calls) == 1
    clock.t += 2                # pause over: one retry, fails, pause doubles to 60 s
    rt.guidance_layers("coder", "c")
    assert len(calls) == 2 and rt._lessons_failures == 2
    clock.t += 59
    rt.guidance_layers("coder", "d")
    assert len(calls) == 2


def test_success_resets_backoff(monkeypatch):
    state = {"up": False}

    def flaky(clock):
        if state["up"]:
            return {"k": "Check the Windows path handling."}
        clock.t += 5.0
        return {}
    clock, calls = _palace(monkeypatch, flaky)
    rt.guidance_layers("coder", "a")
    assert rt._lessons_failures == 1
    state["up"] = True
    clock.t += 31
    layers = dict(rt.guidance_layers("coder", "b"))
    assert "Windows path" in layers["lessons"] and rt._lessons_failures == 0 and rt._lessons_off_until <= clock.t


def test_fast_empty_reply_is_healthy_not_unavailable(monkeypatch):
    clock, calls = _palace(monkeypatch, lambda clock: {})
    assert rt.guidance_layers("coder", "a") == []        # no lessons yet is fine, nothing to warn about
    assert rt._lessons_failures == 0


def test_unavailable_note_asks_for_a_check_and_a_not_checked_entry():
    assert "check the current state yourself" in rt.LESSONS_UNAVAILABLE_NOTE
    assert "NOT CHECKED" in rt.LESSONS_UNAVAILABLE_NOTE
