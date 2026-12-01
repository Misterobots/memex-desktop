"""Round trips through the real stores on SQLite: write with the store's own functions, read back with its own functions.

Many store writes are fire-and-forget (they log and swallow errors), so every test reads back what it wrote; a silent
failure then shows up as missing data instead of passing.
"""
import os
import sys
import time

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))


def test_conversations_save_update_list_and_delete():
    import conversation_store as cs
    cs.init_table()
    cs.save_conversation("me", {"id": "c1", "title": "first", "createdAt": 1, "updatedAt": 5, "messages": [{"role": "user", "content": "hi"}]})
    cs.save_conversation("me", {"id": "c2", "title": "second", "createdAt": 2, "updatedAt": 9})
    cs.save_conversation("me", {"id": "c1", "title": "first (edited)", "createdAt": 1, "updatedAt": 12})
    cs.save_conversation("other", {"id": "c3", "title": "not mine", "createdAt": 3, "updatedAt": 3})
    mine = cs.list_conversations("me")
    assert [c["id"] for c in mine] == ["c1", "c2"] and mine[0]["title"] == "first (edited)"            # newest first, upserted
    assert cs.delete_conversation("me", "c2") in (True, None) and [c["id"] for c in cs.list_conversations("me")] == ["c1"]
    assert [c["id"] for c in cs.list_conversations("other")] == ["c3"]


def test_preferences_upsert_per_owner_and_namespace():
    import prefs_store as ps
    ps.init_table()
    ps.save_prefs("me", "ui", {"theme": "dark"}, 10)
    ps.save_prefs("me", "ui", {"theme": "light", "n": 2}, 20)
    ps.save_prefs("me", "other", {"x": 1}, 30)
    assert ps.get_prefs("me", "ui") == {"theme": "light", "n": 2}
    assert ps.get_prefs("me", "other") == {"x": 1}
    assert not ps.get_prefs("someone", "ui")


def test_goals_full_lifecycle():
    from goals import store as gs
    gs.init_tables()
    now = "2026-10-07T12:00:00Z"
    gs.create_goal({"id": "g1", "thread_id": "t1", "owner_id": "me", "objective": "ship it", "status": "active",
                    "created_at": now, "updated_at": now, "completed_at": None, "tokens_used": 0, "time_used_seconds": 0})
    assert gs.get_goal("g1")["objective"] == "ship it" and gs.get_active_by_thread("t1", "me")["id"] == "g1"
    gs.update_usage("g1", 100, 7, now)
    gs.update_usage("g1", 50, 3, now)
    g = gs.get_goal("g1")
    assert g["tokens_used"] == 150 and g["time_used_seconds"] == 10
    gs.upsert_plan_steps("g1", [{"id": "s1", "goal_id": "g1", "step": "design", "status": "pending", "ord": 0}, {"id": "s2", "goal_id": "g1", "step": "build", "status": "pending", "ord": 1}])
    gs.update_step_status("s1", "completed")
    steps = gs.get_plan_steps("g1")
    assert [(s["id"], s["status"]) for s in steps] == [("s1", "completed"), ("s2", "pending")]
    gs.add_evidence({"id": "e1", "goal_id": "g1", "requirement": "tests", "evidence_type": "test_result", "evidence_ref": "42 passed", "created_at": now})
    assert gs.get_evidence("g1")[0]["evidence_ref"] == "42 passed"
    gs.set_status("g1", "complete", now, completed_at=now)
    assert gs.get_goal("g1")["status"] == "complete" and gs.get_active_by_thread("t1", "me") is None
    assert [x["id"] for x in gs.list_goals("me")] == ["g1"]


def test_swarm_runs_workers_diff_and_listing():
    import swarm_run_store as rs
    rs.init_table()
    rs.create_run("co1", "sess1", "me", "Build a thing", "scope text", int(time.time()))
    rs.create_run("co1", "sess1", "me", "Build a thing", "scope text", int(time.time()))        # idempotent
    rs.upsert_worker("co1", "w1", "coder", "write code", "build", "Ada", "running", started_at=time.time())
    rs.upsert_worker("co1", "w1", "coder", "write code", "build", "Ada", "completed", output="done", completed_at=time.time())
    rs.update_run_phase("co1", 2, "Implementation")
    rs.set_diff("co1", "diff --git a/x b/x\n+hello\n")
    rs.update_metadata("co1", "me", title="Renamed")
    rs.finish_run("co1", "completed", workers_total=1, workers_completed=1, summary="all good", ended_at=int(time.time()))
    run = rs.get_run("co1", "me")
    assert run["title"] == "Renamed" and run["status"] == "completed" and run["workers_completed"] == 1 and run["phase_name"] == "Implementation"
    assert [w["status"] for w in rs.get_workers("co1", "me")] == ["completed"] and rs.get_workers("co1", "me")[0]["output"] == "done"
    assert "hello" in rs.get_diff("co1", "me") and rs.get_run("co1", "intruder") is None
    assert [r["coordination_id"] for r in rs.list_runs("me")] == ["co1"] and rs.list_runs("me", running_only=True) == []


def test_run_state_survives_a_restart_marker_and_cancel():
    import swarm_run_store as rs
    rs.init_table()
    rs.create_run("a", "s", "me", "t", None, int(time.time()))
    rs.create_run("b", "s", "me", "t", None, int(time.time()))
    rs.reconcile_stale_runs("restarted")
    assert rs.get_run("a", "me")["status"] != "running"
    rs.create_run("c", "s", "me", "t", None, int(time.time()))
    assert rs.cancel_run("c", "me") in (True, None) and rs.get_run("c", "me")["status"] in ("cancelled", "canceled")


def test_run_events_append_in_order_and_page_by_sequence():
    import swarm_run_event_store as ev
    ev.init_table()
    for i in range(5):
        ev.append_event("co1", "me", i, "tool_start", {"n": i, "text": "x" * 10})
    ev.append_event("co1", "me", 2, "tool_start", {"n": 2, "text": "duplicate seq"})                  # idempotent per seq
    events = ev.list_events("co1", "me")
    assert [e["seq"] for e in events] == [0, 1, 2, 3, 4]
    assert [e["seq"] for e in ev.list_events("co1", "me", after_seq=2)] == [3, 4]
    assert ev.list_events("co1", "intruder") == []


def test_run_local_and_repo_context():
    import swarm_run_local_store as local
    import swarm_run_repo_store as repo
    import swarm_run_store as rs
    rs.init_table(); local.init_table(); repo.init_table()
    rs.create_run("co1", "sess1", "me", "t", None, int(time.time()))             # the foreign key needs the run to exist
    local.create("co1", "proj1", "C:/work/proj")
    assert local.get("co1")["source_path"] == "C:/work/proj" and 0 not in local.get_many(["co1", "nope"]) and "co1" in local.get_many(["co1", "nope"])
    repo.create("co1", "proj1", "https://example.test/r.git", "feature")
    repo.set_local_branch("co1", "local-feature", bundle_data=b"\x00bundle\xff")
    repo.update_branch("co1", "feature-2")
    r = repo.get("co1")
    assert r["git_url"] == "https://example.test/r.git" and r["base_branch"] == "main"
    assert bytes(repo.get_bundle("co1")) == b"\x00bundle\xff" and "co1" in repo.get_many(["co1"])


def test_dev_projects_enforce_unique_names_per_user_and_list_newest_first():
    from dev_projects import store as ps
    from memex_db import pg
    ps.init_tables()
    a = ps.create_project("p1", "me", "alpha", "git", "https://example.test/a.git", "main", "/w/alpha")
    ps.create_project("p2", "me", "beta", "local", None, "main", "/w/beta")
    assert a["name"] == "alpha" and a["git_url"] == "https://example.test/a.git"
    with pytest.raises(pg.errors.UniqueViolation):
        ps.create_project("p3", "me", "alpha", "git", None, "main", "/w/other")
    assert {p["name"] for p in ps.list_projects("me")} == {"alpha", "beta"} and ps.list_projects("someone-else") == []
    ps.set_git_url("p2", "me", "https://example.test/b.git", "dev")
    assert ps.get_project("p2", "me")["git_ref"] == "dev" and ps.get_project("p2", "intruder") is None
    ps.delete_project("p1", "me")
    assert ps.get_project("p1", "me") is None


def test_dev_sessions_keep_their_open_goal_list_as_a_list():
    from dev_sessions import store as ss
    ss.init_tables()
    created = ss.create_session("s1", "me", project_id="p1", view_mode="code", open_goal_ids=["g1", "g2"])
    assert created["open_goal_ids"] == ["g1", "g2"]
    ss.update_session("s1", "me", active_file="src/app.ts", open_goal_ids=["g3"])
    got = ss.get_session("s1", "me")
    assert got["active_file"] == "src/app.ts" and got["open_goal_ids"] == ["g3"]
    assert [s["id"] for s in ss.list_sessions("me")] == ["s1"] and ss.get_session("s1", "intruder") is None
    ss.archive_session("s1", "me")
    assert "s1" not in [s["id"] for s in ss.list_sessions("me")] or ss.get_session("s1", "me").get("archived")


def test_approvals_are_requested_decided_and_scoped_to_their_owner():
    from dev_harness import approval_service as ap
    ap.init_table()
    row = ap.request(owner_id="me", session_id="s1", task_id=None, call_id="call1", tool_name="bash", arguments={"cmd": "ls"}, permission_mode="ask")
    assert row["call_id"] == "call1"
    assert ap.get("call1", "me")["tool_name"] == "bash" and ap.get("call1", "intruder") is None
    assert ap.decide(call_id="call1", owner_id="me", approved=True, decided_by="me")["decision"] == "approved"
    assert ap.get("call1", "me")["decision"] == "approved"
    with pytest.raises(PermissionError):
        ap.decide(call_id="call1", owner_id="intruder", approved=True, decided_by="intruder")
    ap.request(owner_id="me", session_id="s1", task_id=None, call_id="call2", tool_name="bash", arguments={}, permission_mode="ask", expires_at=int(time.time()) - 5)
    assert ap.decide(call_id="call2", owner_id="me", approved=True, decided_by="me")["decision"] == "expired"      # too late to approve


def test_checkpoints_round_trip_json_and_report_recovery_work():
    from dev_harness import checkpoints as ck
    ck.init_table()
    assert ck.save_checkpoint("me", "s1", status="recovery_required", turn=4, data={"pending_tools": [{"call_id": "c1"}], "note": "x"}) is True
    got = ck.get_checkpoint("me", "s1")
    assert got["turn"] == 4 and got["data"]["pending_tools"] == [{"call_id": "c1"}]
    assert ck.save_checkpoint("me", "s1", status="completed", turn=5, data={}) is True
    assert ck.get_checkpoint("me", "s1")["turn"] == 5 and ck.get_checkpoint("intruder", "s1") is None
    assert ck.list_recovery_required("me") == []


def test_workspace_lifecycle_transitions_and_reaping():
    from coordination import workspace_lifecycle as wl
    wl.init_table()
    created = wl.create(owner_id="me", session_id="sess1", task_id="t1", repository_ref="https://example.test/r.git", branch="b", base_branch="main", lease_seconds=60)
    wid = created["worktree_id"]
    assert wl.get(worktree_id=wid, owner_id="me")["branch"] == "b" and wl.get(worktree_id=wid, owner_id="intruder") is None
    moved = wl.transition(worktree_id=wid, owner_id="me", status="entered", diff_ref="d1", lease_seconds=60)
    assert moved["lifecycle_status"] == "entered" or moved["status"] == "entered"
    # a lease that has run out is reaped: UPDATE ... RETURNING hands back the ids
    assert wl.reap_abandoned(now=int(time.time()) + 10_000) == [wid]
    assert wl.reap_abandoned(now=int(time.time()) + 10_000) == []                      # already abandoned: nothing more to reap
    assert wl.get(worktree_id=wid, owner_id="me")["lifecycle_status"] == "abandoned"


def test_github_audit_rows_append_and_the_latest_one_wins():
    import github_push_audit_store as push
    import github_publish_audit_store as pub
    push.init_table(); pub.init_table()
    push.record("co1", "me", "preview_shown", target_repo="r/x", target_branch="b")
    push.record("co1", "me", "push_succeeded", pr_number=7, pr_url="https://example.test/pull/7")
    assert push.latest("co1", "me")["pr_number"] == 7 and push.latest("co1", "intruder") is None
    pub.record("proj1", "me", pub._VALID_STAGES and sorted(pub._VALID_STAGES)[0], target_repo="r/x")
    assert pub.latest("proj1", "me")["target_repo"] == "r/x"


def test_template_registry_seeds_records_summarises_versions_and_prunes():
    import datetime as dt
    from expertise.template_registry import PerformanceRecord, TemplateRegistry
    from memex_db import pg
    reg = TemplateRegistry()
    assert reg.initialize() is True and reg.initialize() is True                       # schema + seeds, and again on the next start
    templates = reg.list_templates()
    assert templates, "no default templates were seeded"
    tid = templates[0].id
    assert reg.get_template(tid).id == tid and isinstance(reg.get_template(tid).capabilities, list)
    assert reg.list_templates(intent=templates[0].intent)
    for score in (0.9, 0.8, 0.4):
        assert reg.record_performance(PerformanceRecord(template_id=tid, template_version=templates[0].current_version, final_score=score,
                                                         solver_score=score, corrector_invoked=score < 0.5, iterations=2, latency_ms=100)) is True
    summary = reg.get_performance_summary(tid, window_hours=24)
    assert summary.total_invocations == 3 and summary.successful_invocations == 2
    assert round(summary.avg_score, 3) == 0.7 and summary.score_stddev and summary.avg_latency_ms == 100
    new = reg.bump_version(tid, {"system_prompt": "a better prompt", "capabilities": ["search", "code"]})
    assert new.version.endswith(".1") or new.version != templates[0].current_version
    assert new.system_prompt == "a better prompt" and new.capabilities == ["search", "code"] and new.created_at is not None
    assert reg.get_template(tid).current_version == new.version and reg.get_template(tid).current_version != templates[0].current_version
    assert reg.get_template_version(tid, new.version).system_prompt == "a better prompt"
    # pruning: a record from 40 days ago goes, a fresh one stays
    con = pg.connect("")
    con.cursor().execute("INSERT INTO swarm.performance_history (template_id, template_version, final_score, recorded_at) VALUES (%s, %s, %s, %s)",
                         (tid, "1.0", 0.1, dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=40)))
    con.commit(); con.close()
    assert reg.prune_old_records(days=30) == 1
    assert reg.get_performance_summary(tid, window_hours=24).total_invocations == 3


# ── stores that hold secrets ──────────────────────────────────────────────────
SECRET = "sk-ant-THIS-MUST-NEVER-APPEAR-ON-DISK-0123456789"
needs_crypto = pytest.mark.skipif(__import__("importlib").util.find_spec("cryptography") is None, reason="needs the cryptography package")


def raw_bytes_of_every_database_file(data_dir):
    out = b""
    for name in os.listdir(data_dir):
        if name.endswith((".sqlite", ".sqlite-wal", ".sqlite-shm")):
            with open(os.path.join(data_dir, name), "rb") as f:
                out += f.read()
    return out


@needs_crypto
def test_provider_keys_are_encrypted_at_rest_round_trip_and_keep_the_model_selection(tmp_path):
    import provider_keys as pk
    pk.upsert_key("me", "anthropic", SECRET, label="work")
    pk.upsert_key("me", "anthropic", SECRET, label="work (renamed)")                   # upsert, not a second row
    got = pk.get_key("me", "anthropic")
    assert got.get_api_key() == SECRET and got.label == "work (renamed)" and got.created_at is not None
    assert got.selected_models in ([], None) or got.get_selection() == []
    pk.set_selection("me", "anthropic", ["claude-opus-4-20250514"])
    assert pk.get_key("me", "anthropic").get_selection() == ["claude-opus-4-20250514"]
    assert [c["provider"] for c in pk.list_connected("me")] == ["anthropic"] and pk.list_connected("someone") == []
    assert pk.get_user_anthropic_key("me") == SECRET
    assert SECRET.encode() not in raw_bytes_of_every_database_file(tmp_path / "data")             # never plaintext in the file
    assert pk.delete_key("me", "anthropic") is True and pk.get_key("me", "anthropic") is None


@needs_crypto
def test_github_tokens_are_encrypted_at_rest_and_round_trip(tmp_path):
    import github_oauth as oauth
    import github_push_tokens as push
    oauth.upsert_token("me", "octo", SECRET, scopes="repo")
    t = oauth.get_token("me")
    assert t.github_username == "octo" and t.get_plaintext_token() == SECRET and t.scopes == "repo"
    push.init_table()
    push.upsert_token("me", "octo", SECRET)
    assert push.get_token("me") == SECRET and push.get_status("me")
    assert SECRET.encode() not in raw_bytes_of_every_database_file(tmp_path / "data")
    oauth.delete_token("me"); push.delete_token("me")
    assert oauth.get_token("me") is None and push.get_token("me") is None


@needs_crypto
def test_the_encryption_key_is_random_per_install_and_never_the_old_built_in_one(tmp_path, monkeypatch):
    import base64, hashlib
    from memex_db import secrets
    monkeypatch.delenv("TOKEN_ENCRYPTION_KEY", raising=False)
    old_builtin = base64.urlsafe_b64encode(hashlib.sha256(b"dev-github-oauth-key-not-for-prod").digest())
    first = secrets.token_key()
    assert first != old_builtin and secrets.token_key() == first                       # stable across calls
    assert (tmp_path / "data" / "token.key").exists()
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "other"))
    assert secrets.token_key() != first                                                # another install, another key
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", "supplied-by-the-app")
    assert secrets.token_key() == b"supplied-by-the-app"                               # the app's keychain key wins


@needs_crypto
def test_a_value_encrypted_under_one_key_is_unreadable_under_another(tmp_path, monkeypatch):
    import provider_keys as pk
    from cryptography.fernet import Fernet, InvalidToken
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
    pk.upsert_key("me", "anthropic", SECRET)
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
    with pytest.raises(InvalidToken):
        pk.get_key("me", "anthropic").get_api_key()
