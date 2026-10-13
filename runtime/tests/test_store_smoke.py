"""Every harness store creates its tables on SQLite, with no Postgres.

Most ``init_table`` functions swallow their own errors and log a warning ("... init failed (non-fatal)"), so a broken
CREATE TABLE would look like success. This test fails on any warning from the store and then checks the tables exist.
"""
import importlib
import inspect
import logging
import os
import re
import sqlite3
import sys

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

# (module, init function, a table that must exist afterwards)
STORES = [
    ("conversation_store", "init_table", None),
    ("coordination.workspace_lifecycle", "init_table", None),
    ("dev_harness.approval_service", "init_table", None),
    ("dev_harness.checkpoints", "init_table", None),
    ("dev_projects.store", "init_tables", None),
    ("dev_sessions.store", "init_tables", None),
    ("github_publish_audit_store", "init_table", None),
    ("github_push_audit_store", "init_table", None),
    ("github_push_tokens", "init_table", None),
    ("goals.store", "init_tables", "goals"),
    ("prefs_store", "init_table", None),
    ("swarm_run_event_store", "init_table", None),
    ("swarm_run_local_store", "init_table", None),
    ("swarm_run_repo_store", "init_table", None),
    ("swarm_run_store", "init_table", "swarm_runs"),
]


def tables(data_dir):
    names = set()
    for f in os.listdir(data_dir):
        if f.endswith(".sqlite"):
            con = sqlite3.connect(os.path.join(data_dir, f))
            names |= {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            con.close()
    return names


@pytest.mark.parametrize("module,init,expected_table", STORES, ids=[s[0] for s in STORES])
def test_the_store_creates_its_tables(module, init, expected_table, tmp_path, monkeypatch, caplog):
    data = tmp_path / "data"
    monkeypatch.setenv("MEMEX_DATA_DIR", str(data))
    mod = importlib.import_module(module)
    with caplog.at_level(logging.WARNING):
        getattr(mod, init)()
        getattr(mod, init)()                                      # and again: init runs on every start
    problems = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert problems == [], f"{module}.{init} logged: {problems}"
    created = tables(str(data))
    assert created, f"{module}.{init} created no tables"
    if expected_table:
        assert expected_table in created
    # not just "some table": every table the module's source says it creates must exist (a logger that does not
    # propagate would hide a failed CREATE TABLE from the warning check above)
    wanted = {m.group(1).split(".")[-1] for m in re.finditer(r"CREATE TABLE IF NOT EXISTS\s+([\w\.]+)", inspect.getsource(mod), re.I)}
    assert wanted, f"{module}: no CREATE TABLE found in source, the test is not checking anything"
    assert wanted <= created, f"{module}.{init} did not create: {sorted(wanted - created)}"
