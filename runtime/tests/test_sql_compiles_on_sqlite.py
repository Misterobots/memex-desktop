"""Every SQL statement in the harness compiles on SQLite against the real schema.

The statements are pulled out of the source with ``ast`` (the first argument of every ``.execute(...)``), run
through the Postgres-to-SQLite translation with dummy parameters, and handed to SQLite's ``EXPLAIN``, which parses and
plans a statement without running it. That catches syntax Postgres accepts and SQLite does not, and any table or
column a statement names that the schema does not have. Statements built at run time (f-strings) cannot be checked
this way and are counted, so the number is visible.
"""
import ast
import importlib
import os
import re
import sys

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

SKIP_DIRS = {"tests", "__pycache__", "memex_db", "memex_memory", "node_modules"}
SKIP_FILES = {"kay_service.py"}      # already SQLite, with its own database whose tables it creates at run time
DML = re.compile(r"^\s*(SELECT|INSERT|UPDATE|DELETE|WITH)\b", re.I)
STORE_INITS = [
    ("conversation_store", "init_table"), ("coordination.workspace_lifecycle", "init_table"), ("dev_harness.approval_service", "init_table"),
    ("dev_harness.checkpoints", "init_table"), ("dev_projects.store", "init_tables"), ("dev_sessions.store", "init_tables"),
    ("github_publish_audit_store", "init_table"), ("github_push_audit_store", "init_table"), ("github_push_tokens", "init_table"),
    ("goals.store", "init_tables"), ("prefs_store", "init_table"), ("swarm_run_event_store", "init_table"),
    ("swarm_run_local_store", "init_table"), ("swarm_run_repo_store", "init_table"), ("swarm_run_store", "init_table"), ("work_items.store", "init_table"), ("work_items.proofs", "init_table"), ("work_items.gauntlet", "init_table"), ("coordination.watchdogs", "init_table"), ("harness.consent", "init_table"),
]


def sql_literals():
    """[(file, line, sql)] for statically known SQL, and a count of dynamic ones."""
    found, dynamic = [], 0
    for root, dirs, files in os.walk(_AGENTS):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            if not name.endswith(".py") or name in SKIP_FILES:
                continue
            path = os.path.join(root, name)
            try:
                tree = ast.parse(open(path, encoding="utf-8-sig").read())
            except SyntaxError:
                continue
            for node in ast.walk(tree):
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "execute" and node.args:
                    arg = node.args[0]
                    if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                        if DML.match(arg.value):
                            found.append((os.path.relpath(path, _AGENTS), node.lineno, arg.value))
                    elif isinstance(arg, (ast.JoinedStr, ast.BinOp)):
                        dynamic += 1
    return found, dynamic


@pytest.fixture(scope="module")
def schema(tmp_path_factory):
    data = tmp_path_factory.mktemp("sqlcheck") / "data"
    os.environ["MEMEX_DATA_DIR"] = str(data)
    for module, init in STORE_INITS:
        getattr(importlib.import_module(module), init)()
    from memex_db import pg
    import github_oauth
    import provider_keys
    provider_keys._get_conn().close()
    github_oauth._get_conn().close()
    con = pg.connect("")
    con.cursor().execute(open(os.path.join(_AGENTS, "expertise", "schema.sql"), encoding="utf-8").read())
    con.commit()
    yield con
    con.close()
    os.environ.pop("MEMEX_DATA_DIR", None)


def dummy_params(sql):
    named = re.findall(r"%\((\w+)\)s", sql)
    if named:
        return {n: 1 for n in named}
    n_any = len(re.findall(r"=\s*ANY\s*\(\s*%s\s*\)", sql, re.I))
    n_all = len(re.findall(r"(?<!%)%s", sql))
    return tuple([[1, 2]] * 0) + tuple(1 for _ in range(n_all))   # lists are expanded by the translation; 1 stands in for each marker


def test_every_static_sql_statement_compiles_against_the_schema(schema):
    from memex_db.pg import translate
    statements, dynamic = sql_literals()
    assert len(statements) > 100, f"found only {len(statements)} statements: the extraction is not working"
    failures = []
    cur = schema._db.cursor()
    for path, line, sql in statements:
        params = dummy_params(sql)
        # a list stands in for each ANY(%s) marker so the IN (...) expansion is exercised too
        any_positions = [i for i, m in enumerate(re.finditer(r"=\s*ANY\s*\(\s*%s\s*\)|(?<!%)%s", sql, re.I)) if m.group(0).lstrip().startswith("=")]
        if isinstance(params, tuple):
            params = tuple([1, 2] if i in any_positions else v for i, v in enumerate(params))
        try:
            text, bound, _ = translate(sql, params if params != () else None)
            cur.execute("EXPLAIN " + text, bound)
        except Exception as e:      # noqa: BLE001
            failures.append(f"{path}:{line}: {str(e)[:90]}  <- {' '.join(sql.split())[:110]}")
    print(f"\n{len(statements)} static statements checked, {dynamic} built at run time (not checked)")
    assert not failures, f"{len(failures)} statements do not compile on SQLite:\n" + "\n".join(failures)
