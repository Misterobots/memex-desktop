"""Remembered "always allow" grants survive the .hivecode -> .memex file rename."""
import json

from test_gauntlet_routing import _import_main


def _point(monkeypatch, main, tmp_path):
    new = tmp_path / ".memex_auto_approve.json"
    old = tmp_path / ".hivecode_auto_approve.json"
    monkeypatch.setattr(main, "_WORKSPACE_AUTO_APPROVE_FILE", str(new))
    monkeypatch.setattr(main, "_LEGACY_WORKSPACE_AUTO_APPROVE_FILE", str(old))
    return new, old


def test_legacy_file_is_read_when_new_file_missing(tmp_path, monkeypatch):
    main = _import_main()
    new, old = _point(monkeypatch, main, tmp_path)
    old.write_text(json.dumps({"u1": ["git"]}))
    assert main._load_workspace_auto_approve() == {"u1": ["git"]}


def test_save_writes_new_name_and_new_file_wins(tmp_path, monkeypatch):
    main = _import_main()
    new, old = _point(monkeypatch, main, tmp_path)
    old.write_text(json.dumps({"u1": ["git"]}))
    main._save_workspace_auto_approve({"u1": ["git", "run_command"]})
    assert json.loads(new.read_text()) == {"u1": ["git", "run_command"]}
    assert main._load_workspace_auto_approve() == {"u1": ["git", "run_command"]}


def test_no_files_gives_empty(tmp_path, monkeypatch):
    main = _import_main()
    _point(monkeypatch, main, tmp_path)
    assert main._load_workspace_auto_approve() == {}
