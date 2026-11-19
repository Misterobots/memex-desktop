"""The audit log must land somewhere writable in an installed app."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from security.audit_logger import AuditLogger


def test_audit_log_goes_to_the_app_data_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    path = AuditLogger.__new__(AuditLogger)._get_default_log_file()
    assert path == os.path.join(str(tmp_path), "logs", "audit", "audit.log")


def test_an_unwritable_folder_falls_back_instead_of_failing(tmp_path, monkeypatch):
    blocked = tmp_path / "blocked"
    blocked.write_text("a file, so makedirs below it fails")
    monkeypatch.setenv("MEMEX_DATA_DIR", str(blocked))
    path = AuditLogger.__new__(AuditLogger)._get_default_log_file()
    assert os.path.isdir(os.path.dirname(path))
