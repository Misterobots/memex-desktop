"""memex_db.pg: the psycopg2-shaped SQLite layer the harness stores run on. Each test is a construct a real store uses."""
import datetime as dt
import os
import sys
import threading

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from memex_db import pg  # noqa: E402
from memex_db.pg import split_statements, translate  # noqa: E402


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))
    conn = pg.connect("")
    yield conn
    conn.close()


def run(conn, sql, params=None, dict_rows=False):
    cur = conn.cursor(cursor_factory=pg.extras.RealDictCursor) if dict_rows else conn.cursor()
    cur.execute(sql, params)
    return cur


# ── translation ───────────────────────────────────────────────────────────────
def test_percent_s_becomes_question_marks_and_double_percent_a_literal():
    sql, params, _ = translate("SELECT * FROM t WHERE a = %s AND b LIKE '100%%' AND c = %s AND d LIKE %s", (1, 2, "x%%"))
    assert sql == "SELECT * FROM t WHERE a = ? AND b LIKE '100%%' AND c = ? AND d LIKE ?" and params == (1, 2, "x%%")
    assert translate("SELECT 'a%sb'", (1,))[0] == "SELECT 'a%sb'"                       # inside a string it is text
    assert translate("SELECT * FROM t WHERE a LIKE 'x%'")[0] == "SELECT * FROM t WHERE a LIKE 'x%'"   # no params: a literal %


def test_named_parameters():
    sql, params, _ = translate("UPDATE t SET a = %(a)s WHERE id = %(id)s", {"a": 1, "id": 2})
    assert sql == "UPDATE t SET a = :a WHERE id = :id" and params == {"a": 1, "id": 2}


def test_any_with_a_list_becomes_in_with_one_marker_per_item_and_an_empty_list_matches_nothing():
    sql, params, _ = translate("SELECT * FROM t WHERE x = %s AND id = ANY(%s) AND y = %s", ("a", [1, 2, 3], "b"))
    assert sql == "SELECT * FROM t WHERE x = ? AND id IN (?, ?, ?) AND y = ?" and params == ("a", 1, 2, 3, "b")
    sql, params, _ = translate("SELECT * FROM t WHERE id = ANY(%s)", ([],))
    assert sql == "SELECT * FROM t WHERE id IN (NULL)" and params == ()


def test_casts_for_update_and_epoch_are_rewritten_but_text_in_quotes_is_not():
    assert translate("SELECT a::text, %s::jsonb, b::text[] FROM t FOR UPDATE SKIP LOCKED", (1,))[0].split() == ["SELECT", "a,", "?,", "b", "FROM", "t"]
    assert translate("SELECT EXTRACT(EPOCH FROM NOW())")[0] == "SELECT CAST(strftime('%s', NOW()) AS REAL)"
    assert translate("SELECT '::text FOR UPDATE'")[0] == "SELECT '::text FOR UPDATE'"


def test_ddl_rewrites():
    assert "id INTEGER PRIMARY KEY AUTOINCREMENT" in translate("CREATE TABLE s.t (id BIGSERIAL PRIMARY KEY)")[0]
    sql = translate("CREATE TABLE swarm.c (g TEXT REFERENCES swarm.goals(id) ON DELETE CASCADE, tags TEXT[], at TIMESTAMPTZ DEFAULT NOW())")[0]
    assert "REFERENCES goals(id)" in sql and "TEXTARRAY" in sql and "DEFAULT (NOW())" in sql
    assert translate("CREATE UNIQUE INDEX IF NOT EXISTS idx_a ON swarm.goals (a)")[0] == "CREATE UNIQUE INDEX IF NOT EXISTS swarm.idx_a ON goals (a)"
    assert translate("CREATE SCHEMA IF NOT EXISTS swarm")[0] == ""
    assert translate("ALTER TABLE swarm.t ADD COLUMN IF NOT EXISTS c TEXT")[0] == "ALTER TABLE swarm.t ADD COLUMN c TEXT"


def test_statements_split_outside_strings_and_comments():
    assert split_statements("CREATE TABLE a (x TEXT); -- done; really\nINSERT INTO a VALUES ('p;q');") == [
        "CREATE TABLE a (x TEXT)", "INSERT INTO a VALUES ('p;q')"]


# ── behaviour ─────────────────────────────────────────────────────────────────
def test_the_swarm_schema_works_with_foreign_keys_cascade_and_indexes(db):
    run(db, "CREATE SCHEMA IF NOT EXISTS swarm")
    run(db, "CREATE TABLE IF NOT EXISTS swarm.goals (id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK (status IN ('active','done')))")
    run(db, "CREATE TABLE IF NOT EXISTS swarm.steps (id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES swarm.goals(id) ON DELETE CASCADE)")
    run(db, "CREATE INDEX IF NOT EXISTS idx_steps_goal ON swarm.steps (goal_id)")
    run(db, "CREATE INDEX IF NOT EXISTS idx_steps_goal ON swarm.steps (goal_id)")                  # idempotent
    run(db, "INSERT INTO swarm.goals (id, status) VALUES (%s, %s)", ("g1", "active"))
    run(db, "INSERT INTO swarm.steps (id, goal_id) VALUES (%s, %s)", ("s1", "g1"))
    db.commit()
    run(db, "DELETE FROM swarm.goals WHERE id = %s", ("g1",))
    assert run(db, "SELECT COUNT(*) FROM swarm.steps").fetchone()[0] == 0
    with pytest.raises(pg.IntegrityError):
        run(db, "INSERT INTO swarm.goals (id, status) VALUES (%s, %s)", ("g2", "bogus"))


def test_dict_rows_and_plain_rows(db):
    run(db, "CREATE TABLE t (a INT, b TEXT)")
    run(db, "INSERT INTO t VALUES (%s, %s)", (1, "x"))
    assert run(db, "SELECT a, b FROM t", dict_rows=True).fetchall() == [{"a": 1, "b": "x"}]
    assert run(db, "SELECT a, b FROM t").fetchone() == (1, "x")
    assert isinstance(run(db, "SELECT a FROM t", dict_rows=True).fetchone(), dict)


def test_timestamps_come_back_timezone_aware_and_now_works_as_a_default_and_in_updates(db):
    run(db, "CREATE TABLE t (id INT PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT NOW(), seen TIMESTAMPTZ)")
    run(db, "INSERT INTO t (id) VALUES (1)")
    run(db, "UPDATE t SET seen = NOW() WHERE id = %s", (1,))
    run(db, "INSERT INTO t (id, seen) VALUES (%s, %s)", (2, dt.datetime(2026, 1, 2, 3, 4, 5, tzinfo=dt.timezone.utc)))
    rows = {r["id"]: r for r in run(db, "SELECT * FROM t", dict_rows=True).fetchall()}
    assert rows[1]["created_at"].tzinfo is not None and abs((dt.datetime.now(dt.timezone.utc) - rows[1]["created_at"]).total_seconds()) < 30
    assert rows[1]["seen"].isoformat().endswith("+00:00") and rows[2]["seen"] == dt.datetime(2026, 1, 2, 3, 4, 5, tzinfo=dt.timezone.utc)
    assert rows[1]["created_at"].isoformat()                                           # callers call .isoformat()
    assert run(db, "SELECT EXTRACT(EPOCH FROM NOW()) - EXTRACT(EPOCH FROM created_at) FROM t WHERE id = 1").fetchone()[0] < 30


def test_json_arrays_booleans_and_uuids_round_trip_as_python_objects(db):
    run(db, "CREATE TABLE t (id TEXT, meta JSONB, tags TEXT[], ok BOOLEAN, raw BYTEA)")
    run(db, "INSERT INTO t VALUES (%s, %s, %s, %s, %s)", ("a", pg.Json({"k": [1, 2]}), ["x", "y"], True, pg.Binary(b"\x00\x01")))
    run(db, "INSERT INTO t VALUES (%s, %s, %s, %s, %s)", ("b", {"plain": "dict"}, [], False, None))
    a, b = run(db, "SELECT * FROM t ORDER BY id", dict_rows=True).fetchall()
    assert a["meta"] == {"k": [1, 2]} and a["tags"] == ["x", "y"] and a["ok"] is True and a["raw"] == b"\x00\x01"
    assert b["meta"] == {"plain": "dict"} and b["tags"] == [] and b["ok"] is False
    assert run(db, "SELECT meta::jsonb FROM t WHERE id = %s", ("a",)).fetchone()[0] == {"k": [1, 2]}
    run(db, "CREATE TABLE u (id UUID DEFAULT gen_random_uuid(), n INT)")
    run(db, "INSERT INTO u (n) VALUES (1)")
    assert len(str(run(db, "SELECT id FROM u").fetchone()[0])) == 36


def test_upsert_returning_and_rowcount(db):
    run(db, "CREATE TABLE kv (k TEXT PRIMARY KEY, v INT NOT NULL)")
    cur = run(db, "INSERT INTO kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v RETURNING k, v", ("a", 1))
    assert cur.fetchone() == ("a", 1)
    cur = run(db, "INSERT INTO kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v RETURNING v", ("a", 2))
    assert cur.fetchone() == (2,)
    assert run(db, "INSERT INTO kv VALUES (%s, %s) ON CONFLICT DO NOTHING", ("a", 9)).rowcount == 0
    assert run(db, "UPDATE kv SET v = v + 1 WHERE k = %s", ("a",)).rowcount == 1
    assert run(db, "DELETE FROM kv WHERE k = ANY(%s)", (["a", "zzz"],)).rowcount == 1


def test_transactions_commit_rollback_and_the_with_block(db, tmp_path):
    run(db, "CREATE TABLE t (n INT)")
    db.commit()
    run(db, "INSERT INTO t VALUES (1)")
    db.rollback()
    assert run(db, "SELECT COUNT(*) FROM t").fetchone()[0] == 0
    with db:
        run(db, "INSERT INTO t VALUES (2)")
    other = pg.connect("")                                           # a second connection sees what was committed
    assert other.cursor().execute("SELECT n FROM t").fetchall() == [(2,)]
    other.close()
    with pytest.raises(RuntimeError):
        with db:
            run(db, "INSERT INTO t VALUES (3)")
            raise RuntimeError("boom")
    assert run(db, "SELECT COUNT(*) FROM t").fetchone()[0] == 1


def test_errors_are_the_ones_callers_catch(db):
    run(db, "CREATE TABLE t (id INT PRIMARY KEY)")
    run(db, "INSERT INTO t VALUES (1)")
    with pytest.raises(pg.errors.UniqueViolation):
        run(db, "INSERT INTO t VALUES (1)")
    with pytest.raises(pg.IntegrityError):
        run(db, "INSERT INTO t VALUES (1)")
    with pytest.raises(pg.errors.UndefinedTable):
        run(db, "SELECT * FROM nope")
    with pytest.raises(pg.Error):
        run(db, "SELEKT 1")


def test_add_column_if_not_exists_is_idempotent_and_multi_statement_scripts_run(db):
    run(db, "CREATE TABLE t (a INT); CREATE INDEX IF NOT EXISTS idx_t ON t (a);")
    run(db, "ALTER TABLE t ADD COLUMN IF NOT EXISTS b TEXT")
    run(db, "ALTER TABLE t ADD COLUMN IF NOT EXISTS b TEXT")
    run(db, "INSERT INTO t (a, b) VALUES (%s, %s)", (1, "x"))
    assert run(db, "SELECT b FROM t").fetchone() == ("x",)


def test_serial_ids_and_executemany_and_iteration(db):
    run(db, "CREATE TABLE t (id SERIAL PRIMARY KEY, n INT)")
    db.cursor().executemany("INSERT INTO t (n) VALUES (%s)", [(5,), (6,), (7,)])
    assert [r[0] for r in run(db, "SELECT id FROM t ORDER BY id")] == [1, 2, 3]
    assert run(db, "SELECT n FROM t ORDER BY n").fetchmany(2) == [(5,), (6,)]


def test_many_writers_wait_for_each_other_instead_of_failing(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))
    setup = pg.connect("")
    run(setup, "CREATE TABLE swarm.runs (id TEXT PRIMARY KEY, n INT)")
    setup.commit()
    setup.close()
    errors = []

    def writer(k):
        try:
            for i in range(25):
                c = pg.connect("")
                try:
                    run(c, "INSERT INTO swarm.runs VALUES (%s, %s)", (f"{k}-{i}", i))
                    c.commit()
                finally:
                    c.close()
        except Exception as e:      # noqa: BLE001
            errors.append(repr(e))

    threads = [threading.Thread(target=writer, args=(k,)) for k in range(8)]
    [t.start() for t in threads]
    [t.join(60) for t in threads]
    check = pg.connect("")
    assert errors == [] and run(check, "SELECT COUNT(*) FROM swarm.runs").fetchone()[0] == 200
    check.close()


def test_a_postgres_dsn_is_ignored_and_a_sqlite_dsn_is_honoured(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))
    c = pg.connect("postgresql://user:pw@somehost:5432/db")
    c.close()
    assert (tmp_path / "data" / "harness.sqlite").exists()
    c = pg.connect(f"sqlite:///{tmp_path / 'own' / 'x.sqlite'}")
    c.close()
    assert (tmp_path / "own" / "x.sqlite").exists()


# ── the constructs found by scanning the real stores ──────────────────────────
def test_interval_with_a_parameter_inside_the_quotes_filters_by_time(db):
    run(db, "CREATE TABLE ev (id INT, recorded_at TIMESTAMPTZ DEFAULT NOW())")
    now = dt.datetime.now(dt.timezone.utc)
    for i, age_hours in enumerate([1, 30, 24 * 40]):
        run(db, "INSERT INTO ev (id, recorded_at) VALUES (%s, %s)", (i, now - dt.timedelta(hours=age_hours)))
    window = run(db, "SELECT id FROM ev WHERE recorded_at > CURRENT_TIMESTAMP - INTERVAL '%s hours' ORDER BY id", (24,)).fetchall()
    assert window == [(0,)]
    assert run(db, "SELECT COUNT(*) FROM ev WHERE recorded_at > NOW() - INTERVAL '48 hours'").fetchone()[0] == 2     # a literal number
    assert run(db, "DELETE FROM ev WHERE recorded_at < CURRENT_TIMESTAMP - INTERVAL '%s days'", (30,)).rowcount == 1


def test_parameters_after_an_interval_still_line_up(db):
    run(db, "CREATE TABLE ev (tid TEXT, at TIMESTAMPTZ, score REAL)")
    run(db, "INSERT INTO ev VALUES (%s, NOW(), %s)", ("a", 0.5))
    row = run(db, "SELECT COUNT(*) FROM ev WHERE tid = %s AND at > NOW() - INTERVAL '%s hours' AND score >= %s", ("a", 2, 0.1)).fetchone()
    assert row[0] == 1


def test_stddev_variance_and_filtered_aggregates_match_postgres(db):
    run(db, "CREATE TABLE s (g TEXT, v REAL)")
    for g, v in [("a", 2), ("a", 4), ("a", 4), ("a", 4), ("a", 5), ("a", 5), ("a", 7), ("a", 9), ("b", 1), ("a", None)]:
        run(db, "INSERT INTO s VALUES (%s, %s)", (g, v))
    sd, var, sd_pop = run(db, "SELECT STDDEV(v), VARIANCE(v), STDDEV_POP(v) FROM s WHERE g = %s", ("a",)).fetchone()
    assert round(sd, 4) == 2.1381 and round(var, 4) == 4.5714 and sd_pop == 2.0          # sample vs population, nulls skipped
    assert run(db, "SELECT STDDEV(v) FROM s WHERE g = %s", ("b",)).fetchone()[0] is None   # one value has no sample deviation
    n, avg = run(db, "SELECT COUNT(*) FILTER (WHERE v >= 5), AVG(v) FILTER (WHERE g = %s) FROM s", ("b",)).fetchone()
    assert n == 4 and avg == 1.0


def test_an_empty_array_default_and_current_timestamp_use_one_consistent_format(db):
    run(db, "CREATE TABLE p (id INT PRIMARY KEY, tags TEXT[] NOT NULL DEFAULT ARRAY[]::text[], at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP)")
    run(db, "INSERT INTO p (id) VALUES (1)")
    run(db, "INSERT INTO p (id, at) VALUES (2, CURRENT_TIMESTAMP)")
    run(db, "ALTER TABLE p ADD COLUMN IF NOT EXISTS more TEXT[] NOT NULL DEFAULT ARRAY[]::text[]")
    rows = run(db, "SELECT * FROM p ORDER BY id", dict_rows=True).fetchall()
    assert rows[0]["tags"] == [] and rows[0]["more"] == [] and rows[1]["at"].tzinfo is not None
    raw = run(db, "SELECT CAST(at AS TEXT) FROM p WHERE id = 1").fetchone()[0]
    assert "T" in raw and raw.endswith("+00:00")                                         # the same shape now() writes
