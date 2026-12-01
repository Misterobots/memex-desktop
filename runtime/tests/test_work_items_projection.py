"""C4: read-only Markdown copies of a run's work items (docs/specs/WORK_ITEMS.md sections 8, 10)."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

import swarm_run_event_store  # noqa: E402
from work_items import projection, store  # noqa: E402

OWNER, RUN = "alice", "coord-proj"
RB = {"CHANGED": "a.py: fix", "EVIDENCE": "pytest ok", "NOT CHECKED": "windows paths", "UNCERTAINTY": "none", "NEXT": "none"}


@pytest.fixture(autouse=True)
def tmp_db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))
    store.init_table()
    swarm_run_event_store.init_table()
    monkeypatch.setattr(projection, "_graphify", lambda root: None)
    yield
    projection._roots.clear()


@pytest.fixture
def worktree(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)
    assert projection.register_root(RUN, OWNER, str(root), "Add login\nWith OAuth")
    return root


def read(root, name):
    return (root / name).read_text(encoding="utf-8")


def test_files_are_written_on_a_transition_with_the_header(worktree):
    item = store.create(RUN, OWNER, title="Write the form", body="Fields and validation", destination="coder")
    for name in projection.FILES:
        assert read(worktree, name).startswith(projection.HEADER)
    assert "# Spec: Add login" in read(worktree, "SPEC.md") and "Write the form" in read(worktree, "SPEC.md")
    store.claim(item, "w1")
    assert "| 1 | open | claimed | w1 | claimed |" in read(worktree, "PROGRESS.md")


def test_done_items_and_their_result_block_land_in_proof(worktree):
    item = store.create(RUN, OWNER, title="Write the form", body="b", destination="coder")
    assert "No finished work items yet." in read(worktree, "PROOF.md")
    store.claim(item, "w1")
    store.close(item, "w1", "done", "completed", result_block=RB)
    proof = read(worktree, "PROOF.md")
    assert "## Write the form" in proof and "- **NOT CHECKED:** windows paths" in proof
    assert "not acceptance" in proof


def test_projection_is_idempotent_and_leaves_unchanged_files_alone(worktree):
    store.create(RUN, OWNER, title="t", body="b", destination="coder")
    assert projection.project(RUN, OWNER) == []  # nothing changed since the create's own projection
    mtimes = {n: (worktree / n).stat().st_mtime_ns for n in projection.FILES}
    projection.project(RUN, OWNER)
    assert {n: (worktree / n).stat().st_mtime_ns for n in projection.FILES} == mtimes


def test_hand_edits_are_overwritten_on_the_next_transition(worktree):
    item = store.create(RUN, OWNER, title="t", body="b", destination="coder")
    (worktree / "SPEC.md").write_text("my notes", encoding="utf-8")
    store.claim(item, "w1")
    assert read(worktree, "SPEC.md").startswith(projection.HEADER)


def test_files_are_kept_out_of_git_add(worktree):
    store.create(RUN, OWNER, title="t", body="b", destination="coder")
    (worktree / "real.py").write_text("x = 1\n", encoding="utf-8")
    subprocess.run(["git", "add", "-A"], cwd=worktree, check=True)
    staged = subprocess.run(["git", "diff", "--cached", "--name-only"], cwd=worktree, capture_output=True, text=True).stdout.split()
    assert staged == ["real.py"]
    projection.exclude_from_git(str(worktree))  # a second call adds no duplicate lines
    exclude = (worktree / ".git" / "info" / "exclude").read_text(encoding="utf-8").splitlines()
    assert exclude.count("/SPEC.md") == 1
    assert not (worktree / ".gitignore").exists(), "never touch the committed ignore file"


def test_runs_without_a_registered_worktree_are_skipped(tmp_path):
    store.create("coord-other", OWNER, title="t", body="b", destination="coder")
    assert projection.project("coord-other", OWNER) == []
    assert not projection.register_root("coord-x", OWNER, str(tmp_path / "missing"))


def test_a_projection_failure_never_breaks_the_transition(worktree, monkeypatch):
    monkeypatch.setattr(projection, "write", lambda *a: (_ for _ in ()).throw(OSError("disk full")))
    item = store.create(RUN, OWNER, title="t", body="b", destination="coder")
    assert store.claim(item, "w1")
    assert store.get_item(item, OWNER)["state"] == "claimed"


def test_render_orders_states_and_escapes_table_cells():
    items = [{"item_id": "a", "title": "Done one", "body": "", "destination": "coder", "state": "done", "result_block": RB},
             {"item_id": "b", "title": "Active", "body": "", "destination": "tester", "state": "claimed"}]
    trans = {"a": [{"seq": 0, "from_state": None, "to_state": "open", "actor": "coordinator", "reason": "a|b\nc", "at": 0}]}
    out = projection.render("Goal", items, trans)
    spec = out["SPEC.md"]
    assert spec.index("## Claimed") < spec.index("## Done")
    assert "a\\|b c" in out["PROGRESS.md"]
