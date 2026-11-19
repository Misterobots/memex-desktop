"""A Redis-shaped key/value and queue store on SQLite, so the harness needs no Redis server.

The harness uses Redis for three things: locks and one-time tokens (``SET key value NX EX``, ``GET``, ``DELETE``, one
compare-and-delete script), work queues shared by separate processes (``RPUSH`` / ``BLPOP`` / ``LPOP`` / ``LREM`` /
``LLEN``), and short-lived state with an expiry (``SETEX``). This module offers exactly those commands with Redis's
semantics, on one SQLite file in the harness data folder (``kv.sqlite``). Several processes on one machine (the
harness, the repair daemon, a task-injecting script) share it the way they shared the server.

    from memex_db import kv as redis
    r = redis.Redis(decode_responses=True)           # local: the SQLite file
    r = redis.Redis(host="redis.example.test")        # a host given explicitly still means a real Redis server

Behaviours worth knowing:
  * A host is the only thing that selects a real Redis. No host (the default) is always the local file; it cannot be
    "unreachable", which removes the old failure modes where locks silently stopped working or events went to an
    in-memory fallback no other process could see.
  * ``BLPOP`` waits by polling the file (50 ms at first, backing off to 200 ms): fine for work queues, not a pub/sub bus.
  * ``EVAL`` runs only the one script Memex uses (compare-and-delete); anything else raises ``NotImplementedError``.
  * Expiry is checked when a key is read or written, and expired keys are swept on writes.
"""
from __future__ import annotations

import fnmatch
import re
import sqlite3
import threading
import time
import types
from typing import Any, Iterable, Optional

from . import paths

try:                                         # share the real library's exception types when it is installed
    from redis.exceptions import ConnectionError, RedisError, ResponseError, TimeoutError  # type: ignore  # noqa: A004
except ImportError:                          # pragma: no cover - exercised where redis is not installed
    class RedisError(Exception):             # type: ignore[no-redef]
        pass

    class ConnectionError(RedisError):       # type: ignore[no-redef]  # noqa: A001
        pass

    class ResponseError(RedisError):         # type: ignore[no-redef]
        pass

    class TimeoutError(RedisError):          # type: ignore[no-redef]  # noqa: A001
        pass

exceptions = types.SimpleNamespace(RedisError=RedisError, ConnectionError=ConnectionError, ResponseError=ResponseError, TimeoutError=TimeoutError)

_now = time.time                             # one place to replace in tests
_COMPARE_AND_DELETE = re.compile(
    r"local\s+value\s*=\s*redis\.call\(\s*'GET'\s*,\s*KEYS\[1\]\s*\)\s*;\s*if\s+value\s*==\s*ARGV\[1\]\s+then\s+"
    r"redis\.call\(\s*'DEL'\s*,\s*KEYS\[1\]\s*\)\s*;\s*return\s+1\s+end\s*;\s*return\s+0\s*$", re.I)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS kv  (k TEXT PRIMARY KEY, v BLOB NOT NULL, exp REAL);
CREATE TABLE IF NOT EXISTS lst (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT NOT NULL, v BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS lst_k ON lst (k, id);
"""


def _enc(value: Any) -> bytes:
    if isinstance(value, (bytes, bytearray, memoryview)):
        return bytes(value)
    if isinstance(value, bool):
        return b"1" if value else b"0"
    return str(value).encode("utf-8")


class Redis:
    """The commands Memex uses, with Redis's return values."""

    def __new__(cls, host: Optional[str] = None, port: int = 6379, db: int = 0, password: Optional[str] = None,
                decode_responses: bool = False, **kwargs: Any):
        if host:                                                  # an explicit host means a real server
            try:
                import redis as real  # type: ignore
            except ImportError as e:
                raise ConnectionError(f"a Redis host ({host}) is configured but the 'redis' package is not installed") from e
            return real.Redis(host=host, port=port, db=db, password=password, decode_responses=decode_responses, **kwargs)
        return super().__new__(cls)

    def __init__(self, host: Optional[str] = None, port: int = 6379, db: int = 0, password: Optional[str] = None,
                 decode_responses: bool = False, **_: Any) -> None:
        self._decode = decode_responses
        self._lock = threading.RLock()
        self._db: Optional[sqlite3.Connection] = None

    @classmethod
    def from_url(cls, url: str = "", **kwargs: Any) -> "Redis":
        from urllib.parse import urlparse
        return cls(host=urlparse(url).hostname if url else None, **kwargs)

    # -- plumbing
    def _conn(self) -> sqlite3.Connection:
        if self._db is None:
            path = paths.data_dir() / "kv.sqlite"
            path.parent.mkdir(parents=True, exist_ok=True)
            db = sqlite3.connect(str(path), timeout=30, isolation_level=None, check_same_thread=False)
            db.execute("PRAGMA busy_timeout=30000")
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=NORMAL")
            db.executescript(_SCHEMA)
            self._db = db
        return self._db

    def _tx(self):
        """A write transaction that holds the lock from its first statement: read-modify-write is then atomic."""
        outer = self

        class Tx:
            def __enter__(self_inner) -> sqlite3.Connection:
                outer._lock.acquire()
                try:
                    c = outer._conn()
                    c.execute("BEGIN IMMEDIATE")
                    return c
                except BaseException:
                    outer._lock.release()
                    raise

            def __exit__(self_inner, exc_type, *_) -> None:
                try:
                    outer._conn().execute("ROLLBACK" if exc_type else "COMMIT")
                finally:
                    outer._lock.release()
        return Tx()

    def _out(self, b: Optional[bytes]) -> Any:
        if b is None:
            return None
        b = bytes(b)
        return b.decode("utf-8", errors="replace") if self._decode else b

    @staticmethod
    def _live(c: sqlite3.Connection, key: str) -> Optional[tuple]:
        row = c.execute("SELECT v, exp FROM kv WHERE k = ?", (key,)).fetchone()
        if row and row[1] is not None and row[1] <= _now():
            c.execute("DELETE FROM kv WHERE k = ?", (key,))
            return None
        return row

    # -- connection
    def ping(self) -> bool:
        with self._lock:
            self._conn().execute("SELECT 1")
        return True

    def close(self) -> None:
        with self._lock:
            if self._db is not None:
                self._db.close()
                self._db = None

    # -- strings
    def set(self, name: str, value: Any, ex: Optional[float] = None, px: Optional[float] = None, nx: bool = False, xx: bool = False,
            **_: Any):
        ttl = ex if ex is not None else (px / 1000.0 if px is not None else None)
        with self._tx() as c:
            exists = self._live(c, name) is not None
            if (nx and exists) or (xx and not exists):
                return None
            c.execute("DELETE FROM kv WHERE exp IS NOT NULL AND exp <= ?", (_now(),))                  # sweep
            c.execute("INSERT INTO kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, exp = excluded.exp",
                      (name, _enc(value), (_now() + float(ttl)) if ttl is not None else None))
            return True

    def setex(self, name: str, time: float, value: Any) -> bool:
        return bool(self.set(name, value, ex=time))

    def setnx(self, name: str, value: Any) -> bool:
        return bool(self.set(name, value, nx=True))

    def get(self, name: str):
        with self._tx() as c:
            row = self._live(c, name)
            return self._out(row[0]) if row else None

    def getdel(self, name: str):
        with self._tx() as c:
            row = self._live(c, name)
            if row:
                c.execute("DELETE FROM kv WHERE k = ?", (name,))
            return self._out(row[0]) if row else None

    def delete(self, *names: str) -> int:
        n = 0
        with self._tx() as c:
            for name in names:
                n += 1 if self._live(c, name) else 0
                c.execute("DELETE FROM kv WHERE k = ?", (name,))
                n += c.execute("DELETE FROM lst WHERE k = ?", (name,)).rowcount and 1 or 0
        return n

    def exists(self, *names: str) -> int:
        with self._tx() as c:
            return sum(1 for name in names if self._live(c, name) or c.execute("SELECT 1 FROM lst WHERE k = ? LIMIT 1", (name,)).fetchone())

    def expire(self, name: str, time: float) -> bool:
        with self._tx() as c:
            if not self._live(c, name):
                return False
            c.execute("UPDATE kv SET exp = ? WHERE k = ?", (_now() + float(time), name))
            return True

    def ttl(self, name: str) -> int:
        with self._tx() as c:
            row = self._live(c, name)
            if not row:
                return -2
            return -1 if row[1] is None else max(0, int(round(row[1] - _now())))

    def incrby(self, name: str, amount: int = 1) -> int:
        with self._tx() as c:
            row = self._live(c, name)
            try:
                current = int(bytes(row[0]).decode()) if row else 0
            except ValueError as e:
                raise ResponseError("value is not an integer or out of range") from e
            new = current + int(amount)
            c.execute("INSERT INTO kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
                      (name, str(new).encode(), row[1] if row else None))
            return new

    def incr(self, name: str, amount: int = 1) -> int:
        return self.incrby(name, amount)

    def decr(self, name: str, amount: int = 1) -> int:
        return self.incrby(name, -amount)

    def keys(self, pattern: str = "*"):
        with self._tx() as c:
            c.execute("DELETE FROM kv WHERE exp IS NOT NULL AND exp <= ?", (_now(),))
            names = [r[0] for r in c.execute("SELECT k FROM kv UNION SELECT DISTINCT k FROM lst")]
        return [self._out(n.encode()) for n in names if fnmatch.fnmatchcase(n, pattern)]

    # -- lists (queues)
    def rpush(self, name: str, *values: Any) -> int:
        with self._tx() as c:
            c.executemany("INSERT INTO lst (k, v) VALUES (?, ?)", [(name, _enc(v)) for v in values])
            return c.execute("SELECT COUNT(*) FROM lst WHERE k = ?", (name,)).fetchone()[0]

    def lpush(self, name: str, *values: Any) -> int:
        with self._tx() as c:
            for v in values:                                                  # each goes in front of the last
                c.execute("INSERT INTO lst (id, k, v) VALUES ((SELECT COALESCE(MIN(id), 0) - 1 FROM lst), ?, ?)", (name, _enc(v)))
            return c.execute("SELECT COUNT(*) FROM lst WHERE k = ?", (name,)).fetchone()[0]

    def _pop(self, c: sqlite3.Connection, name: str, left: bool) -> Optional[bytes]:
        row = c.execute(f"SELECT id, v FROM lst WHERE k = ? ORDER BY id {'ASC' if left else 'DESC'} LIMIT 1", (name,)).fetchone()
        if row is None:
            return None
        c.execute("DELETE FROM lst WHERE id = ?", (row[0],))
        return row[1]

    def lpop(self, name: str, count: Optional[int] = None):
        with self._tx() as c:
            if count is None:
                return self._out(self._pop(c, name, True))
            out = [self._pop(c, name, True) for _ in range(count)]
            return [self._out(v) for v in out if v is not None] or None

    def rpop(self, name: str, count: Optional[int] = None):
        with self._tx() as c:
            if count is None:
                return self._out(self._pop(c, name, False))
            out = [self._pop(c, name, False) for _ in range(count)]
            return [self._out(v) for v in out if v is not None] or None

    def _blocking_pop(self, keys: Any, timeout: float, left: bool):
        names = [keys] if isinstance(keys, (str, bytes)) else list(keys)
        names = [n.decode() if isinstance(n, bytes) else n for n in names]
        deadline = None if not timeout else _now() + float(timeout)
        delay = 0.05
        while True:
            with self._lock:                         # a plain read first: idle consumers must not take the write lock every poll
                c = self._conn()
                waiting = any(c.execute("SELECT 1 FROM lst WHERE k = ? LIMIT 1", (n,)).fetchone() for n in names)
            if waiting:
                with self._tx() as c:
                    for name in names:
                        v = self._pop(c, name, left)
                        if v is not None:
                            return (self._out(name.encode()), self._out(v))
            if deadline is not None and _now() >= deadline:
                return None
            remaining = (deadline - _now()) if deadline is not None else delay
            time.sleep(max(0.001, min(delay, remaining)))
            delay = min(delay * 1.5, 0.2)

    def blpop(self, keys: Any, timeout: float = 0):
        return self._blocking_pop(keys, timeout, True)

    def brpop(self, keys: Any, timeout: float = 0):
        return self._blocking_pop(keys, timeout, False)

    def llen(self, name: str) -> int:
        with self._tx() as c:
            return c.execute("SELECT COUNT(*) FROM lst WHERE k = ?", (name,)).fetchone()[0]

    def lrange(self, name: str, start: int, end: int):
        with self._tx() as c:
            rows = [r[0] for r in c.execute("SELECT v FROM lst WHERE k = ? ORDER BY id", (name,))]
        n = len(rows)
        start = max(0, n + start) if start < 0 else start
        end = n + end if end < 0 else end
        return [self._out(v) for v in rows[start:end + 1]] if start <= end else []

    def lrem(self, name: str, count: int, value: Any) -> int:
        target = _enc(value)
        with self._tx() as c:
            ids = [r[0] for r in c.execute("SELECT id FROM lst WHERE k = ? AND v = ? ORDER BY id " + ("DESC" if count < 0 else "ASC"), (name, target))]
            if count:
                ids = ids[:abs(count)]
            c.executemany("DELETE FROM lst WHERE id = ?", [(i,) for i in ids])
            return len(ids)

    def ltrim(self, name: str, start: int, end: int) -> bool:
        with self._tx() as c:
            rows = [r[0] for r in c.execute("SELECT id FROM lst WHERE k = ? ORDER BY id", (name,))]
            n = len(rows)
            s = max(0, n + start) if start < 0 else start
            e = n + end if end < 0 else end
            keep = set(rows[s:e + 1]) if s <= e else set()
            c.executemany("DELETE FROM lst WHERE id = ?", [(i,) for i in rows if i not in keep])
        return True

    # -- scripts
    def eval(self, script: str, numkeys: int, *keys_and_args: Any):
        if _COMPARE_AND_DELETE.match(script.strip()) and numkeys == 1 and len(keys_and_args) == 2:
            key, expected = keys_and_args
            with self._tx() as c:
                row = self._live(c, key)
                if row is not None and bytes(row[0]) == _enc(expected):
                    c.execute("DELETE FROM kv WHERE k = ?", (key,))
                    return 1
                return 0
        raise NotImplementedError("this Redis stand-in runs only the compare-and-delete script Memex uses")
