"""A psycopg2-shaped interface over SQLite, so the harness's stores run without a Postgres server.

The harness's stores were written for Postgres through psycopg2: ``connect``, ``cursor`` (sometimes returning dict
rows), ``commit``/``rollback``, ``%s`` parameters, a ``swarm`` schema, ``NOW()``, ``ON CONFLICT``, ``RETURNING``.
SQLite supports nearly all of that natively. This module covers the difference, and nothing more:

  * ``%s`` / ``%(name)s`` parameters, ``= ANY(%s)`` with a list, ``::type`` casts, ``FOR UPDATE``,
    ``EXTRACT(EPOCH FROM ...)``;
  * DDL: ``SERIAL``, ``TEXT[]``, ``REFERENCES schema.table``, ``CREATE INDEX ... ON schema.table``,
    ``CREATE SCHEMA`` (a no-op: the schema is attached when the connection opens), ``DEFAULT now()``,
    ``ADD COLUMN IF NOT EXISTS``;
  * values: ``TIMESTAMPTZ`` comes back as a timezone-aware ``datetime``, ``JSON``/``JSONB``/``TEXT[]`` as Python
    objects, ``BOOLEAN`` as ``bool``; ``Json(...)``, ``datetime``, ``dict``, ``list``, ``UUID`` go in;
  * exceptions: ``IntegrityError``/``UniqueViolation``/``UndefinedTable``/``OperationalError`` as callers catch them.

Transactions follow psycopg2: the first write opens one, ``commit()``/``rollback()`` ends it, ``with conn:``
commits or rolls back. Writers take SQLite's write lock up front and wait (``busy_timeout``) rather than failing.

Use it by replacing ``import psycopg2`` / ``import psycopg2.extras`` with ``from memex_db import pg as psycopg2``;
the connection string is ignored (the database is chosen by ``MEMEX_DATA_DIR``), except ``sqlite:///path`` for tests.
"""
from __future__ import annotations

import datetime as _dt
import decimal
import json
import re
import sqlite3
import types
import uuid
from pathlib import Path
from typing import Any, Optional

from . import paths

# ── exceptions ────────────────────────────────────────────────────────────────


class Error(Exception):
    pass


class DatabaseError(Error):
    pass


class OperationalError(DatabaseError):
    pass


class IntegrityError(DatabaseError):
    pass


class ProgrammingError(DatabaseError):
    pass


class UniqueViolation(IntegrityError):
    pass


class UndefinedTable(ProgrammingError):
    pass


errors = types.SimpleNamespace(UniqueViolation=UniqueViolation, UndefinedTable=UndefinedTable)


def _wrap(exc: sqlite3.Error) -> Error:
    msg = str(exc)
    if isinstance(exc, sqlite3.IntegrityError):
        return (UniqueViolation if ("UNIQUE" in msg or "PRIMARY KEY" in msg) else IntegrityError)(msg)
    if isinstance(exc, sqlite3.OperationalError):
        return (UndefinedTable if "no such table" in msg else OperationalError)(msg)
    if isinstance(exc, sqlite3.ProgrammingError):
        return ProgrammingError(msg)
    return DatabaseError(msg)


# ── values ────────────────────────────────────────────────────────────────────


class Json:
    """psycopg2.extras.Json: a Python object to be stored as JSON."""

    def __init__(self, obj: Any, dumps=None) -> None:
        self.obj, self._dumps = obj, dumps or json.dumps

    def dumps(self) -> str:
        return self._dumps(self.obj)


def Binary(data: bytes) -> bytes:
    return bytes(data)


def _iso(d: _dt.datetime) -> str:
    return (d if d.tzinfo else d.replace(tzinfo=_dt.timezone.utc)).astimezone(_dt.timezone.utc).isoformat(timespec="microseconds")


def _parse_ts(b: bytes) -> Any:
    s = b.decode() if isinstance(b, (bytes, bytearray)) else str(b)
    try:
        d = _dt.datetime.fromisoformat(s)
    except ValueError:
        return s
    return d if d.tzinfo else d.replace(tzinfo=_dt.timezone.utc)


sqlite3.register_adapter(Json, lambda j: j.dumps())
sqlite3.register_adapter(dict, json.dumps)
sqlite3.register_adapter(list, json.dumps)
sqlite3.register_adapter(_dt.datetime, _iso)
sqlite3.register_adapter(uuid.UUID, str)
sqlite3.register_adapter(decimal.Decimal, float)
for _name in ("JSON", "JSONB", "TEXTARRAY"):
    sqlite3.register_converter(_name, lambda b: json.loads(b.decode()))
for _name in ("TIMESTAMPTZ", "TIMESTAMP"):
    sqlite3.register_converter(_name, _parse_ts)
sqlite3.register_converter("BOOLEAN", lambda b: bool(int(b)))


def _now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="microseconds")


class _Variance:
    """Welford's running variance, for STDDEV / VARIANCE (SQLite has neither). Nulls are skipped, as in SQL."""
    sample = True

    def __init__(self) -> None:
        self.n, self.mean, self.m2 = 0, 0.0, 0.0

    def step(self, value) -> None:
        if value is None:
            return
        self.n += 1
        delta = value - self.mean
        self.mean += delta / self.n
        self.m2 += delta * (value - self.mean)

    def result(self):
        k = self.n - 1 if self.sample else self.n
        return self.m2 / k if self.n and k > 0 else None


def _aggregate(sample: bool, root: bool):
    class Agg(_Variance):
        pass
    Agg.sample = sample
    Agg.finalize = lambda self: (lambda v: None if v is None else (v ** 0.5 if root else v))(self.result())
    return Agg


# ── SQL translation ───────────────────────────────────────────────────────────

_QUOTED = re.compile(r"""('(?:[^']|'')*')|("(?:[^"]|"")*")|(--[^\n]*)|(/\*.*?\*/)""", re.S)
# one pass over the code, in order: `= ANY(%s)` (a list), `%(name)s`, `%s`, `%%`
_PARAM = re.compile(r"=\s*ANY\s*\(\s*%s\s*\)|%\((\w+)\)s|%s|%%", re.I)

# `NOW() - INTERVAL '%s hours'` (the parameter sits INSIDE the quotes: psycopg2 pastes it in). Done on the whole
# statement before quotes are set aside, and turned into a date function with the number as an ordinary parameter.
_INTERVAL = re.compile(r"(?:CURRENT_TIMESTAMP|NOW\(\s*\))\s*([-+])\s*INTERVAL\s*'\s*(%s|\d+)\s*(second|minute|hour|day|month|year)s?\s*'", re.I)
_TS_FORMAT = "%Y-%m-%dT%H:%M:%f+00:00"          # the format now() writes, so text comparison is time comparison

_RULES = [
    (re.compile(r"\bCURRENT_TIMESTAMP\b", re.I), "NOW()"),                                                      # one time format everywhere
    (re.compile(r"\bARRAY\s*\[\s*\]", re.I), "'[]'"),                                                          # an empty array default
    (re.compile(r"::\s*[A-Za-z_][A-Za-z_0-9]*(?:\s*\(\s*\d+\s*\))?(?:\[\])?"), ""),                          # casts
    (re.compile(r"\bFOR\s+UPDATE(?:\s+(?:SKIP\s+LOCKED|NOWAIT))?", re.I), ""),
    (re.compile(r"\bEXTRACT\s*\(\s*EPOCH\s+FROM\s+([\w\.]+(?:\(\s*\))?)\s*\)", re.I), r"CAST(strftime('%s', \1) AS REAL)"),
    (re.compile(r"\b(?:BIG)?SERIAL\s+PRIMARY\s+KEY\b", re.I), "INTEGER PRIMARY KEY AUTOINCREMENT"),
    (re.compile(r"\bTEXT\s*\[\]", re.I), "TEXTARRAY"),
    (re.compile(r"\bREFERENCES\s+\w+\.(\w+)", re.I), r"REFERENCES \1"),
    (re.compile(r"\bDEFAULT\s+(now\(\s*\)|gen_random_uuid\(\s*\))", re.I), r"DEFAULT (\1)"),
    (re.compile(r"\bCREATE\s+(UNIQUE\s+)?INDEX\s+(IF\s+NOT\s+EXISTS\s+)?(\w+)\s+ON\s+(\w+)\.(\w+)", re.I),
     lambda m: f"CREATE {m.group(1) or ''}INDEX {m.group(2) or ''}{m.group(4)}.{m.group(3)} ON {m.group(5)}"),
    (re.compile(r"\bADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\b", re.I), "ADD COLUMN"),
]
_ADD_COLUMN_IF_NOT_EXISTS = re.compile(r"\bADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\b", re.I)
_CREATE_SCHEMA = re.compile(r"^\s*CREATE\s+SCHEMA\b", re.I)


def _segments(sql: str) -> list:
    """[(is_code, text)]: quoted strings, identifiers and comments are left alone by every rewrite."""
    out, pos = [], 0
    for m in _QUOTED.finditer(sql):
        if m.start() > pos:
            out.append((True, sql[pos:m.start()]))
        out.append((False, m.group(0)))
        pos = m.end()
    if pos < len(sql):
        out.append((True, sql[pos:]))
    return out


def split_statements(sql: str) -> list:
    """Split on ';' outside strings and comments (psycopg2 runs a multi-statement string; sqlite3 does not)."""
    stmts, cur = [], []
    for is_code, text in _segments(sql):
        if not is_code:
            cur.append(text)
            continue
        parts = text.split(";")
        for i, part in enumerate(parts):
            cur.append(part)
            if i < len(parts) - 1:
                stmts.append("".join(cur))
                cur = []
    stmts.append("".join(cur))
    keep = []
    for s in stmts:
        lines = s.strip().splitlines()
        while lines and (not lines[0].strip() or lines[0].strip().startswith("--")):     # comments before a statement
            lines.pop(0)
        if lines:
            keep.append("\n".join(lines).strip())
    return keep


def translate(sql: str, params: Any = None) -> tuple:
    """Postgres/psycopg2 SQL and parameters -> (SQLite SQL, SQLite parameters, tolerate_duplicate_column)."""
    if _CREATE_SCHEMA.match(sql):
        return "", (), False
    tolerant = bool(_ADD_COLUMN_IF_NOT_EXISTS.search(sql))
    sql = _INTERVAL.sub(
        lambda m: f"strftime('{_TS_FORMAT}', 'now', '{m.group(1)}' || {m.group(2)} || ' {m.group(3).lower()}s')", sql)
    seq = list(params) if isinstance(params, (list, tuple)) else None
    named = params if isinstance(params, dict) else None
    positional: list = []
    cursor = [0]

    def bind(m: re.Match) -> str:
        tok = m.group(0)
        if tok == "%%":
            return "%"
        if m.group(1):
            return f":{m.group(1)}"
        if tok.startswith("="):                                     # = ANY(%s) with a list -> IN (?, ?, ...)
            items = list(seq[cursor[0]])
            cursor[0] += 1
            positional.extend(items)
            return "IN (" + (", ".join("?" * len(items)) if items else "NULL") + ")"
        positional.append(seq[cursor[0]])
        cursor[0] += 1
        return "?"

    out = []
    for is_code, text in _segments(sql):
        if is_code:
            if params is not None:                                  # with no parameters a '%' is just a '%'
                text = _PARAM.sub(bind, text)
            for pattern, repl in _RULES:
                text = pattern.sub(repl, text)
        out.append(text)
    return "".join(out), (named if named is not None else tuple(positional)), tolerant


# ── rows, cursors, connections ────────────────────────────────────────────────


class RealDictRow(dict):
    pass


def _dict_factory(cursor: sqlite3.Cursor, row: tuple) -> RealDictRow:
    return RealDictRow((col[0], row[i]) for i, col in enumerate(cursor.description))


class RealDictCursor:        # selected by ``cursor(cursor_factory=extras.RealDictCursor)``
    row_factory = staticmethod(_dict_factory)


class DictCursor(RealDictCursor):
    pass


class Cursor:
    def __init__(self, conn: "Connection", factory: Any = None) -> None:
        self.connection = conn
        self._c = conn._db.cursor()
        if factory is not None and getattr(factory, "row_factory", None):
            self._c.row_factory = factory.row_factory
        self.arraysize = 1

    # -- execution
    def execute(self, sql: str, params: Any = None) -> "Cursor":
        statements = split_statements(sql) if ";" in sql else [sql]
        for i, stmt in enumerate(statements):
            # parameters belong to the statement that holds their markers; psycopg2 users pass them with a single statement
            self._run(stmt, params if i == len(statements) - 1 or len(statements) == 1 else None)
        return self

    def _run(self, sql: str, params: Any) -> None:
        text, bound, tolerant = translate(sql, params)
        if not text.strip():
            return
        try:
            self._c.execute(text, bound)
        except sqlite3.OperationalError as e:
            if tolerant and "duplicate column name" in str(e):
                return
            raise _wrap(e) from e
        except sqlite3.Error as e:
            raise _wrap(e) from e

    def executemany(self, sql: str, seq) -> "Cursor":
        seq = list(seq)
        if not seq:
            return self
        text = translate(sql, seq[0])[0]
        rows = [translate(sql, params)[1] for params in seq]
        try:
            self._c.executemany(text, rows)
        except sqlite3.Error as e:
            raise _wrap(e) from e
        return self

    # -- results
    def fetchone(self):
        return self._c.fetchone()

    def fetchall(self):
        return self._c.fetchall()

    def fetchmany(self, size: Optional[int] = None):
        return self._c.fetchmany(size or self.arraysize)

    def __iter__(self):
        return iter(self._c)

    @property
    def rowcount(self) -> int:
        return self._c.rowcount

    @property
    def description(self):
        return self._c.description

    def close(self) -> None:
        self._c.close()

    def __enter__(self) -> "Cursor":
        return self

    def __exit__(self, *exc) -> None:
        self.close()


def _resolve(dsn: Optional[str]) -> tuple:
    """(main database file, {schema: file}). A ``sqlite:///path`` DSN names one file with no attached schemas' own
    files (they live beside it); anything else (a Postgres DSN, empty) means the harness data folder."""
    if dsn and dsn.startswith("sqlite:///"):
        main = Path(dsn[len("sqlite:///"):])
        return main, {s: main.with_name(f"{main.stem}.{s}.sqlite") for s in paths.SCHEMAS}
    return paths.main_db(), {s: paths.schema_db(s) for s in paths.SCHEMAS}


class Connection:
    def __init__(self, dsn: Optional[str] = None) -> None:
        main, schemas = _resolve(dsn)
        main.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(str(main), timeout=30, detect_types=sqlite3.PARSE_DECLTYPES,
                                   isolation_level="IMMEDIATE", check_same_thread=False)
        self._db.create_function("now", 0, _now)
        self._db.create_function("gen_random_uuid", 0, lambda: str(uuid.uuid4()))
        for name, sample, root in (("stddev", True, True), ("stddev_samp", True, True), ("stddev_pop", False, True),
                                   ("variance", True, False), ("var_samp", True, False), ("var_pop", False, False)):
            self._db.create_aggregate(name, 1, _aggregate(sample, root))
        self._db.execute("PRAGMA busy_timeout=30000")
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA synchronous=NORMAL")
        self._db.execute("PRAGMA foreign_keys=ON")
        for schema, file in schemas.items():
            file.parent.mkdir(parents=True, exist_ok=True)
            self._db.execute(f"ATTACH DATABASE ? AS {schema}", (str(file),))
            self._db.execute(f"PRAGMA {schema}.journal_mode=WAL")
        self.closed = 0
        self._autocommit = False

    def cursor(self, cursor_factory: Any = None, **_: Any) -> Cursor:
        return Cursor(self, cursor_factory)

    def commit(self) -> None:
        self._db.commit()

    def rollback(self) -> None:
        self._db.rollback()

    @property
    def autocommit(self) -> bool:
        return self._autocommit

    @autocommit.setter
    def autocommit(self, value: bool) -> None:
        self._autocommit = bool(value)
        self._db.commit()
        self._db.isolation_level = None if value else "IMMEDIATE"

    def set_session(self, *_, **__) -> None:
        pass

    def close(self) -> None:
        if not self.closed:
            self._db.close()
            self.closed = 1

    def __enter__(self) -> "Connection":
        return self

    def __exit__(self, exc_type, *_) -> None:
        (self.rollback if exc_type else self.commit)()


def connect(dsn: Optional[str] = None, *_: Any, **__: Any) -> Connection:
    return Connection(dsn)


# ── pool (psycopg2.pool.ThreadedConnectionPool, minus the pooling: a SQLite connection is cheap) ──────────────

class ThreadedConnectionPool:
    def __init__(self, minconn: int, maxconn: int, dsn: Optional[str] = None, **_: Any) -> None:
        self._dsn = dsn

    def getconn(self) -> Connection:
        return connect(self._dsn)

    def putconn(self, conn: Connection, **_: Any) -> None:
        conn.close()

    def closeall(self) -> None:
        pass


pool = types.SimpleNamespace(ThreadedConnectionPool=ThreadedConnectionPool)
extras = types.SimpleNamespace(RealDictCursor=RealDictCursor, DictCursor=DictCursor, Json=Json, RealDictRow=RealDictRow)
