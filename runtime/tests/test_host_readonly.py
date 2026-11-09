"""Read-only fallback for coordinated runs linked to a host folder.

With no container engine, a run linked to a folder on this machine may read, list
and search that folder and nothing else: writes and commands are refused with a
message naming the Memex sandbox, and no path may leave the folder.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

import pytest

from coordination.sandbox_identity import host_readonly_marker, host_readonly_root, set_current_container
from tools import host_readonly as ro
from tools import sandbox_ops


@pytest.fixture
def project(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "app.py").write_text("def main():\n    return 'hello'\n")
    (tmp_path / "README.md").write_text("# Demo\n")
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "node_modules" / "skip.js").write_text("hello")
    outside = tmp_path.parent / f"{tmp_path.name}-outside.txt"
    outside.write_text("secret")
    yield tmp_path
    outside.unlink(missing_ok=True)


@pytest.fixture
def readonly_target(project):
    set_current_container(host_readonly_marker(str(project)))
    yield project
    set_current_container(None)


def test_marker_round_trips_and_ignores_real_container_names():
    assert host_readonly_root(host_readonly_marker("C:/proj")) == "C:/proj"
    assert host_readonly_root("dev-task-abc") is None
    assert host_readonly_root(None) is None


def test_reads_lists_and_searches_with_workspace_paths(readonly_target):
    assert "return 'hello'" in sandbox_ops.execute_tool("read_file", {"path": "/workspace/src/app.py"})
    # offset and limit line slicing (including string/float parsing from models like Qwen)
    assert sandbox_ops.execute_tool("read_file", {"path": "/workspace/src/app.py", "offset": "2.0", "limit": "1.0"}).strip() == "return 'hello'"
    assert sandbox_ops.execute_tool("read_file", {"path": "/workspace/src/app.py", "offset": 1, "limit": 1}).strip() == "def main():"
    assert "src/" in sandbox_ops.execute_tool("list_directory", {"path": "."})
    assert sandbox_ops.execute_tool("glob", {"pattern": "*.py"}).strip() == "src/app.py"
    hits = sandbox_ops.execute_tool("grep", {"pattern": "hello"})
    assert "src/app.py:2:" in hits
    assert "node_modules" not in hits


@pytest.mark.parametrize("tool,args", [
    ("write_file", {"path": "x.txt", "content": "y"}),
    ("edit_file", {"path": "README.md", "old_string": "Demo", "new_string": "X"}),
    ("run_command", {"command": "echo hi"}),
    ("git", {"command": "status"}),
])
def test_writes_and_commands_are_refused_naming_docker(readonly_target, tool, args):
    out = sandbox_ops.execute_tool(tool, args)
    assert out.startswith("Refused:") and "Memex sandbox" in out
    assert not (readonly_target / "x.txt").exists()
    assert (readonly_target / "README.md").read_text() == "# Demo\n"


def test_paths_cannot_leave_the_linked_folder(readonly_target):
    escape = f"../{readonly_target.name}-outside.txt"
    assert "secret" not in sandbox_ops.execute_tool("read_file", {"path": escape})
    with pytest.raises(ValueError):
        ro._resolve(str(readonly_target), escape)


def test_a_direct_container_lookup_on_a_readonly_target_fails_clearly(readonly_target):
    with pytest.raises(RuntimeError, match="Memex sandbox"):
        sandbox_ops._get_container()


def _gate(answer, monkeypatch):
    import brooks
    monkeypatch.setattr(brooks, "clear_context", lambda **_: None)
    from routing.gates import handle_pending_context
    result = {"handled": False, "user_input": answer}
    events = list(handle_pending_context(
        {"type": "sandbox_fallback", "prompt": "summarize the project", "host_path": "C:/p"},
        answer, "s", "o", None, "", None, False, False, result))
    return result, events


def test_continuing_restores_the_request_and_records_consent(monkeypatch):
    result, _ = _gate("fallback:continue", monkeypatch)
    assert result["handled"] is False
    assert result["user_input"] == "summarize the project"
    assert result["readonly_fallback_ok"] is True


def test_stopping_ends_the_turn_without_running_anything(monkeypatch):
    result, events = _gate("fallback:stop", monkeypatch)
    assert result["handled"] is True
    assert "readonly_fallback_ok" not in result
    assert any(e.get("type") == "response" and "Stopped" in e["content"] for e in events)


def test_an_unrelated_message_drops_the_card_without_consent(monkeypatch):
    result, _ = _gate("what time is it", monkeypatch)
    assert result["handled"] is False
    assert result["user_input"] == "what time is it"
    assert "readonly_fallback_ok" not in result
