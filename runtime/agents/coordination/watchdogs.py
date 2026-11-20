"""Watchdogs (plan J2): runtime rules that notice a run going quiet or bloated and nudge it.

A watchdog belongs to one run and has a trigger and an action:

  trigger  interval       every ``seconds``
           context_bytes  the run's event stream has grown past ``bytes`` (a proxy for how much context it holds)
           stale_item     work item ``item_id`` (or any open item of the run) has had no transition for ``minutes``
  action   refocus        send the refocus questions (prompts/refocus.md) into the run's steering queue
           steer          send ``message`` into the run's steering queue
           ping           record a ping for the coordinator (the run's event stream and the firing log)

Firing rules, so a trigger fires once per occasion rather than on every tick:
- interval fires when ``seconds`` have passed since it last fired (or since it was created).
- context_bytes fires once when the size crosses the threshold, and re-arms only after it drops back below.
- stale_item fires once per quiet stretch, and re-arms when the item moves again.

Watchdogs and their firing state live in the harness database, so they survive a restart: a stretch that was
already reported before the restart is not reported again. ``WatchdogService`` ticks every ``TICK_S`` seconds in
the runtime; ``tick()`` is also callable directly. Watchdogs of finished runs are switched off.
"""
from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Callable, Optional

from memex_db import pg as psycopg2

logger = logging.getLogger("agents.coordination.watchdogs")

TRIGGERS = ("interval", "context_bytes", "stale_item")
ACTIONS = ("refocus", "steer", "ping")
TICK_S = 30
FINISHED = frozenset({"completed", "failed", "cancelled", "canceled"})


class WatchdogError(ValueError):
    pass


@contextmanager
def _db():
    conn = psycopg2.connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_table() -> None:
    with _db() as conn:
        cur = conn.cursor()
        cur.execute("""
            CREATE TABLE IF NOT EXISTS watchdogs (
                watchdog_id TEXT PRIMARY KEY, coordination_id TEXT NOT NULL, owner_id TEXT NOT NULL,
                trigger_kind TEXT NOT NULL, params TEXT NOT NULL, action TEXT NOT NULL, message TEXT NOT NULL DEFAULT '',
                armed INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1,
                last_fired_at BIGINT, fired_count INTEGER NOT NULL DEFAULT 0, mark TEXT,
                created_at BIGINT NOT NULL)""")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_watchdogs_active ON watchdogs (active, coordination_id)")
        cur.execute("""
            CREATE TABLE IF NOT EXISTS watchdog_firings (
                watchdog_id TEXT NOT NULL, coordination_id TEXT NOT NULL, owner_id TEXT NOT NULL,
                action TEXT NOT NULL, detail TEXT NOT NULL, delivered INTEGER NOT NULL, at BIGINT NOT NULL)""")


def _rows(cur) -> list[dict]:
    names = [d[0] for d in cur.description]
    out = []
    for r in cur.fetchall():
        row = dict(zip(names, r))
        row["params"] = json.loads(row["params"] or "{}")
        row["armed"], row["active"] = bool(row["armed"]), bool(row["active"])
        out.append(row)
    return out


def create(coordination_id: str, owner_id: str, trigger: str, params: dict, action: str, message: str = "",
           *, now: int | None = None) -> str:
    if trigger not in TRIGGERS:
        raise WatchdogError(f"trigger must be one of {list(TRIGGERS)}")
    if action not in ACTIONS:
        raise WatchdogError(f"action must be one of {list(ACTIONS)}")
    need = {"interval": "seconds", "context_bytes": "bytes", "stale_item": "minutes"}[trigger]
    value = params.get(need)
    if not isinstance(value, (int, float)) or value <= 0:
        raise WatchdogError(f"{trigger} needs a positive {need}")
    if trigger == "interval" and value < 60:
        raise WatchdogError("an interval watchdog fires at most once a minute")
    if action == "steer" and not message.strip():
        raise WatchdogError("a steer watchdog needs a message")
    wid = f"wd-{uuid.uuid4().hex[:10]}"
    with _db() as conn:
        conn.cursor().execute(
            "INSERT INTO watchdogs (watchdog_id, coordination_id, owner_id, trigger_kind, params, action, message, created_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            (wid, coordination_id, str(owner_id), trigger, json.dumps(params), action, message.strip(), int(now or time.time())))
    return wid


def list_watchdogs(owner_id: str | None = None, coordination_id: str | None = None, active_only: bool = False) -> list[dict]:
    sql, args = "SELECT * FROM watchdogs WHERE 1=1", []
    if owner_id is not None:
        sql, args = sql + " AND owner_id=%s", args + [str(owner_id)]
    if coordination_id:
        sql, args = sql + " AND coordination_id=%s", args + [coordination_id]
    if active_only:
        sql += " AND active=1"
    with _db() as conn:
        cur = conn.cursor()
        cur.execute(sql + " ORDER BY created_at", tuple(args))
        return _rows(cur)


def firings(watchdog_id: str) -> list[dict]:
    with _db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT * FROM watchdog_firings WHERE watchdog_id=%s ORDER BY at", (watchdog_id,))
        names = [d[0] for d in cur.description]
        return [dict(zip(names, r)) for r in cur.fetchall()]


def deactivate(watchdog_id: str, owner_id: str) -> bool:
    with _db() as conn:
        cur = conn.cursor()
        cur.execute("UPDATE watchdogs SET active=0 WHERE watchdog_id=%s AND owner_id=%s", (watchdog_id, str(owner_id)))
        return (cur.rowcount or 0) > 0


def _update(wid: str, **sets) -> None:
    cols = ", ".join(f"{k}=%s" for k in sets)
    with _db() as conn:
        conn.cursor().execute(f"UPDATE watchdogs SET {cols} WHERE watchdog_id=%s", (*sets.values(), wid))


# -- probes (injectable) -----------------------------------------------------------------------------------------

def context_bytes(coordination_id: str, owner_id: str) -> int:
    import swarm_run_event_store
    events = swarm_run_event_store.list_events(coordination_id, owner_id, limit=100000)
    return sum(len(json.dumps(e.get("payload", e), default=str)) for e in events)


def last_progress(coordination_id: str, owner_id: str, item_id: str | None) -> Optional[tuple[str, int]]:
    """(item id, time of its last transition) for the item, or the run's quietest open item. None when none."""
    from work_items import store
    items = [store.get_item(item_id, owner_id)] if item_id else store.list_items(coordination_id, owner_id, ["open", "claimed", "blocked"])
    best = None
    for it in items:
        if not it or it.get("state") not in ("open", "claimed", "blocked"):
            continue
        ts = max((t.get("at") or 0 for t in store.transitions(it["item_id"], owner_id)), default=it.get("updated_at") or 0)
        if best is None or ts < best[1]:
            best = (it["item_id"], int(ts))
    return best


def run_status(coordination_id: str, owner_id: str) -> str | None:
    import swarm_run_store
    run = swarm_run_store.get_run(coordination_id, owner_id) or {}
    return run.get("status")


# -- actions -----------------------------------------------------------------------------------------------------

def deliver(wd: dict, detail: str) -> bool:
    """Carry out a watchdog's action. Returns whether it reached the run."""
    run, owner = wd["coordination_id"], wd["owner_id"]
    if wd["action"] in ("steer", "refocus"):
        import swarm_run_store
        from dev_harness import steering
        session = (swarm_run_store.get_run(run, owner) or {}).get("session_id")
        if not session:
            return False
        if wd["action"] == "steer":
            text = wd["message"]
        else:
            from dev_harness.compaction import refocus_text
            text = refocus_text()
        return bool(steering.push(steering.key(owner, session), f"[Watchdog: {detail}]\n{text}"))
    logger.info("[Watchdog] ping for the coordinator of %s: %s", run, detail)
    return True


@dataclass
class Fired:
    watchdog_id: str
    coordination_id: str
    action: str
    detail: str
    delivered: bool


def _record(wd: dict, detail: str, delivered: bool, now: int) -> Fired:
    with _db() as conn:
        conn.cursor().execute(
            "INSERT INTO watchdog_firings (watchdog_id, coordination_id, owner_id, action, detail, delivered, at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s)",
            (wd["watchdog_id"], wd["coordination_id"], wd["owner_id"], wd["action"], detail, int(delivered), now))
    return Fired(wd["watchdog_id"], wd["coordination_id"], wd["action"], detail, delivered)


def tick(now: int | None = None, *, size: Callable = context_bytes, progress: Callable = last_progress,
         status: Callable = run_status, act: Callable = deliver) -> list[Fired]:
    """Evaluate every active watchdog once. Returns what fired."""
    now = int(now or time.time())
    fired: list[Fired] = []
    for wd in list_watchdogs(active_only=True):
        wid, run, owner, p = wd["watchdog_id"], wd["coordination_id"], wd["owner_id"], wd["params"]
        try:
            if (status(run, owner) or "") in FINISHED:
                _update(wid, active=0)
                continue
            detail = None
            if wd["trigger_kind"] == "interval":
                since = wd["last_fired_at"] or wd["created_at"]
                if now - since >= p["seconds"]:
                    detail = f"every {int(p['seconds'])}s"
            elif wd["trigger_kind"] == "context_bytes":
                n = size(run, owner)
                if n > p["bytes"] and wd["armed"]:
                    detail = f"context reached {n} bytes (limit {int(p['bytes'])})"
                    _update(wid, armed=0)
                elif n <= p["bytes"] and not wd["armed"]:
                    _update(wid, armed=1)
            elif wd["trigger_kind"] == "stale_item":
                found = progress(run, owner, p.get("item_id"))
                if found:
                    item, last = found
                    mark = f"{item}@{last}"
                    if now - last >= p["minutes"] * 60 and wd["mark"] != mark:
                        detail = f"{item} has had no progress for {int((now - last) // 60)} min"
                        _update(wid, mark=mark)
            if detail:
                delivered = act(wd, detail)
                _update(wid, last_fired_at=now, fired_count=wd["fired_count"] + 1)
                fired.append(_record(wd, detail, delivered, now))
        except Exception as exc:  # one broken watchdog must not stop the others
            logger.warning("[Watchdog] %s failed: %s", wid, exc)
    return fired


class WatchdogService:
    """Background ticker for the runtime process."""

    def __init__(self, tick_s: int = TICK_S):
        self.tick_s = tick_s
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        try:
            init_table()
        except Exception as exc:
            logger.warning("[Watchdog] not started: %s", exc)
            return
        self._thread = threading.Thread(target=self._loop, name="watchdogs", daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        while not self._stop.wait(self.tick_s):
            try:
                tick()
            except Exception as exc:
                logger.warning("[Watchdog] tick failed: %s", exc)

    def stop(self) -> None:
        self._stop.set()
