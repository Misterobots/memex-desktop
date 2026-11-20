"""J2: watchdogs fire once per occasion, carry out their action, and survive a restart."""
from __future__ import annotations

import importlib

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from coordination import watchdogs as wd

T0 = 1_800_000_000


@pytest.fixture(autouse=True)
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    wd.init_table()


class Probes:
    def __init__(self):
        self.size, self.progress, self.status, self.acted = 0, None, "running", []

    def tick(self, now):
        return wd.tick(now, size=lambda r, o: self.size, progress=lambda r, o, i: self.progress,
                       status=lambda r, o: self.status, act=lambda w, d: self.acted.append((w["action"], d)) or True)


def test_interval_fires_once_per_interval():
    p = Probes()
    wd.create("coord-1", "alice", "interval", {"seconds": 600}, "ping", now=T0)
    assert p.tick(T0 + 300) == []
    assert len(p.tick(T0 + 600)) == 1
    assert p.tick(T0 + 900) == [] and p.tick(T0 + 1199) == []
    assert len(p.tick(T0 + 1200)) == 1
    assert [a for a, _ in p.acted] == ["ping", "ping"]


def test_context_bytes_fires_once_per_crossing():
    p = Probes()
    wd.create("coord-1", "alice", "context_bytes", {"bytes": 1000}, "refocus", now=T0)
    p.size = 500
    assert p.tick(T0 + 30) == []
    p.size = 1500
    fired = p.tick(T0 + 60)
    assert len(fired) == 1 and "1500 bytes" in fired[0].detail
    assert p.tick(T0 + 90) == [] and p.tick(T0 + 120) == [], "still over the limit: no repeat"
    p.size = 800
    assert p.tick(T0 + 150) == []
    p.size = 1200
    assert len(p.tick(T0 + 180)) == 1, "crossing again fires again"


def test_stale_item_fires_once_per_quiet_stretch():
    p = Probes()
    wd.create("coord-1", "alice", "stale_item", {"minutes": 10}, "steer", "Check in: are you blocked?", now=T0)
    p.progress = ("item-1", T0)
    assert p.tick(T0 + 9 * 60) == []
    fired = p.tick(T0 + 11 * 60)
    assert len(fired) == 1 and "item-1 has had no progress for 11 min" in fired[0].detail
    assert p.tick(T0 + 30 * 60) == [], "same stretch: no repeat"
    p.progress = ("item-1", T0 + 31 * 60)  # it moved
    assert p.tick(T0 + 35 * 60) == []
    assert len(p.tick(T0 + 42 * 60)) == 1


def test_state_survives_a_restart(tmp_path):
    p = Probes()
    wid = wd.create("coord-1", "alice", "stale_item", {"minutes": 10}, "ping", now=T0)
    p.progress = ("item-1", T0)
    assert len(p.tick(T0 + 11 * 60)) == 1
    restarted = importlib.reload(wd)  # a fresh process reads the same database
    p2 = Probes()
    p2.progress = ("item-1", T0)
    assert restarted.tick(T0 + 20 * 60, size=lambda r, o: 0, progress=lambda r, o, i: p2.progress,
                          status=lambda r, o: "running", act=lambda w, d: True) == []
    row = restarted.list_watchdogs("alice")[0]
    assert row["watchdog_id"] == wid and row["fired_count"] == 1 and len(restarted.firings(wid)) == 1


def test_finished_runs_switch_their_watchdogs_off():
    p = Probes()
    wd.create("coord-1", "alice", "interval", {"seconds": 60}, "ping", now=T0)
    p.status = "completed"
    assert p.tick(T0 + 120) == []
    assert wd.list_watchdogs("alice")[0]["active"] is False


def test_steer_and_refocus_reach_the_runs_steering_queue(monkeypatch):
    import swarm_run_store
    from dev_harness import steering
    pushed = []
    monkeypatch.setattr(swarm_run_store, "get_run", lambda run, owner: {"session_id": "s-1"})
    monkeypatch.setattr(steering, "push", lambda key, msg: pushed.append((key, msg)) or True)
    assert wd.deliver({"coordination_id": "c", "owner_id": "alice", "action": "steer", "message": "Wrap up."}, "quiet")
    assert wd.deliver({"coordination_id": "c", "owner_id": "alice", "action": "refocus", "message": ""}, "big")
    assert pushed[0] == (steering.key("alice", "s-1"), "[Watchdog: quiet]\nWrap up.")
    assert pushed[1][1].startswith("[Watchdog: big]\n") and len(pushed[1][1]) > 40
    monkeypatch.setattr(swarm_run_store, "get_run", lambda run, owner: {})
    assert wd.deliver({"coordination_id": "c", "owner_id": "alice", "action": "steer", "message": "x"}, "q") is False


def test_bad_watchdogs_are_refused_and_routes_work():
    with pytest.raises(wd.WatchdogError):
        wd.create("c", "a", "interval", {"seconds": 5}, "ping")
    with pytest.raises(wd.WatchdogError):
        wd.create("c", "a", "stale_item", {"minutes": 5}, "steer")
    with pytest.raises(wd.WatchdogError):
        wd.create("c", "a", "moon_phase", {}, "ping")
    from coordination.watchdogs_routes import router
    app = FastAPI()
    app.include_router(router)
    c, h = TestClient(app), {"X-authentik-uid": "alice"}
    r = c.post("/api/v1/watchdogs", json={"coordination_id": "coord-1", "trigger": "context_bytes", "params": {"bytes": 10}, "action": "ping"}, headers=h)
    wid = r.json()["watchdog_id"]
    assert c.get("/api/v1/watchdogs", headers=h).json()["watchdogs"][0]["watchdog_id"] == wid
    assert c.get("/api/v1/watchdogs", headers={"X-authentik-uid": "bob"}).json()["watchdogs"] == []
    assert c.delete(f"/api/v1/watchdogs/{wid}", headers={"X-authentik-uid": "bob"}).status_code == 404
    assert c.delete(f"/api/v1/watchdogs/{wid}", headers=h).json()["active"] is False
    assert c.post("/api/v1/watchdogs", json={"coordination_id": "c", "trigger": "interval", "params": {"seconds": 1}, "action": "ping"}, headers=h).status_code == 400
