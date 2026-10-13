"""memex_db.kv: the Redis stand-in. Each test is a way the harness really uses Redis."""
import multiprocessing as mp
import os
import sys
import threading
import time

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from memex_db import kv  # noqa: E402


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))


@pytest.fixture
def r():
    c = kv.Redis(decode_responses=True)
    yield c
    c.close()


@pytest.fixture
def clock(monkeypatch):
    t = [1_000_000.0]
    monkeypatch.setattr(kv, "_now", lambda: t[0])
    return t


# ── strings, locks, expiry ────────────────────────────────────────────────────
def test_set_get_delete_and_the_bytes_or_text_choice(tmp_path):
    raw = kv.Redis()
    text = kv.Redis(decode_responses=True)
    assert raw.set("a", "héllo") is True
    assert raw.get("a") == "héllo".encode() and text.get("a") == "héllo"
    assert text.get("missing") is None
    assert raw.delete("a", "missing") == 1 and raw.get("a") is None and raw.exists("a") == 0
    raw.set("n", 5)
    assert text.get("n") == "5"


def test_nx_gives_a_mutex_with_the_expected_return_values(r):
    assert r.set("lock", "me", nx=True, ex=30) is True
    assert r.set("lock", "you", nx=True, ex=30) is None                      # redis returns None when NX fails
    assert r.get("lock") == "me"
    assert r.set("other", "x", xx=True) is None and r.set("lock", "me2", xx=True) is True
    assert r.setnx("fresh", "1") is True and r.setnx("fresh", "2") is False


def test_expiry_ttl_and_setex(r, clock):
    r.set("k", "v", ex=10)
    assert r.ttl("k") == 10 and r.get("k") == "v"
    clock[0] += 9
    assert r.get("k") == "v" and r.ttl("k") == 1
    clock[0] += 2
    assert r.get("k") is None and r.ttl("k") == -2 and r.exists("k") == 0
    r.setex("s", 5, "x")
    assert r.ttl("s") == 5
    r.set("forever", "x")
    assert r.ttl("forever") == -1 and r.expire("forever", 3) is True and r.ttl("forever") == 3 and r.expire("nope", 3) is False
    r.set("p", "x", px=1500)
    assert r.ttl("p") == 2 or r.ttl("p") == 1


def test_an_expired_lock_can_be_taken_again(r, clock):
    assert r.set("lock", "first", nx=True, ex=5) is True
    clock[0] += 6
    assert r.set("lock", "second", nx=True, ex=5) is True and r.get("lock") == "second"


def test_counters_getdel_and_keys(r):
    assert r.incr("c") == 1 and r.incrby("c", 4) == 5 and r.decr("c") == 4
    r.set("text", "abc")
    with pytest.raises(kv.ResponseError):
        r.incr("text")
    r.set("tok", "t1")
    assert r.getdel("tok") == "t1" and r.getdel("tok") is None
    r.set("swarm:a", 1); r.rpush("swarm:q", "x"); r.set("other", 1)
    assert sorted(r.keys("swarm:*")) == ["swarm:a", "swarm:q"]


def test_the_compare_and_delete_script_consumes_a_one_time_token_exactly_once():
    from publish_state import consume_push_confirm
    r = kv.Redis(decode_responses=True)
    r.set("confirm:1", "tok", ex=60)
    assert consume_push_confirm(r, "confirm:1", "wrong") is False and r.get("confirm:1") == "tok"
    assert consume_push_confirm(r, "confirm:1", "tok") is True
    assert consume_push_confirm(r, "confirm:1", "tok") is False                          # a duplicate confirm gets nothing
    with pytest.raises(NotImplementedError):
        r.eval("return redis.call('INCR', KEYS[1])", 1, "x")


def test_many_threads_racing_for_one_lock_produce_exactly_one_winner():
    winners, barrier = [], threading.Barrier(16)

    def go(i):
        c = kv.Redis(decode_responses=True)                                              # each its own client, as separate callers would
        barrier.wait()
        if c.set("gpu_lock", f"holder-{i}", nx=True, ex=30):
            winners.append(i)

    ts = [threading.Thread(target=go, args=(i,)) for i in range(16)]
    [t.start() for t in ts]; [t.join(30) for t in ts]
    assert len(winners) == 1


# ── lists as queues ───────────────────────────────────────────────────────────
def test_lists_are_fifo_and_report_their_length(r):
    assert r.rpush("q", "a") == 1 and r.rpush("q", "b", "c") == 3 and r.llen("q") == 3
    assert r.lrange("q", 0, -1) == ["a", "b", "c"] and r.lrange("q", 1, 1) == ["b"] and r.lrange("q", -2, -1) == ["b", "c"] and r.lrange("q", 5, 9) == []
    assert r.lpop("q") == "a" and r.rpop("q") == "c" and r.lpop("q") == "b" and r.lpop("q") is None and r.llen("q") == 0
    r.rpush("q", "x"); r.lpush("q", "front")
    assert r.lrange("q", 0, -1) == ["front", "x"]


def test_lrem_removes_by_value_from_the_head_the_tail_or_everywhere(r):
    r.rpush("q", "a", "b", "a", "c", "a")
    assert r.lrem("q", 1, "a") == 1 and r.lrange("q", 0, -1) == ["b", "a", "c", "a"]
    assert r.lrem("q", -1, "a") == 1 and r.lrange("q", 0, -1) == ["b", "a", "c"]
    assert r.lrem("q", 0, "a") == 1 and r.lrem("q", 0, "zzz") == 0 and r.lrange("q", 0, -1) == ["b", "c"]
    r.ltrim("q", 0, 0)
    assert r.lrange("q", 0, -1) == ["b"]


def test_blpop_returns_the_key_and_value_waits_for_a_producer_and_times_out(r):
    r.rpush("queue:default", '{"x": 1}')
    assert r.blpop("queue:default", timeout=1) == ("queue:default", '{"x": 1}')
    t0 = time.time()
    assert r.blpop("queue:default", timeout=0.3) is None and 0.25 < time.time() - t0 < 2
    threading.Timer(0.3, lambda: kv.Redis().rpush("queue:late", "hello")).start()
    t0 = time.time()
    got = r.blpop(["queue:none", "queue:late"], timeout=5)
    assert got == ("queue:late", "hello") and time.time() - t0 < 3


def _push_from_another_process(data_dir, n):
    os.environ["MEMEX_DATA_DIR"] = data_dir
    c = kv.Redis()
    for i in range(n):
        c.rpush("queue:system_alert", f"alert-{i}")
    c.close()


def test_a_separate_process_can_feed_a_queue_this_process_consumes(tmp_path):
    ctx = mp.get_context("spawn")
    p = ctx.Process(target=_push_from_another_process, args=(os.environ["MEMEX_DATA_DIR"], 5))
    p.start(); p.join(60)
    assert p.exitcode == 0
    r = kv.Redis(decode_responses=True)
    assert [r.blpop("queue:system_alert", timeout=2)[1] for _ in range(5)] == [f"alert-{i}" for i in range(5)]
    assert r.llen("queue:system_alert") == 0


def test_concurrent_consumers_each_get_every_item_exactly_once():
    prod = kv.Redis()
    for i in range(60):
        prod.rpush("work", f"item-{i}")
    got, lock = [], threading.Lock()

    def consume():
        c = kv.Redis(decode_responses=True)
        while True:
            item = c.lpop("work")
            if item is None:
                return
            with lock:
                got.append(item)

    ts = [threading.Thread(target=consume) for _ in range(6)]
    [t.start() for t in ts]; [t.join(60) for t in ts]
    assert sorted(got) == sorted(f"item-{i}" for i in range(60))


# ── selection of local versus real ────────────────────────────────────────────
def test_no_host_is_local_and_a_host_means_a_real_server(monkeypatch):
    assert isinstance(kv.Redis(host=""), kv.Redis) and isinstance(kv.Redis(host=None), kv.Redis)
    made = {}

    class FakeReal:
        def __init__(self, **kw):
            made.update(kw)

    fake = type(sys)("redis"); fake.Redis = FakeReal
    monkeypatch.setitem(sys.modules, "redis", fake)
    obj = kv.Redis(host="10.9.9.9", port=6380, password="pw", decode_responses=True, socket_timeout=3)
    assert isinstance(obj, FakeReal) and made == {"host": "10.9.9.9", "port": 6380, "db": 0, "password": "pw", "decode_responses": True, "socket_timeout": 3}
    monkeypatch.setitem(sys.modules, "redis", None)                                      # the package is missing
    with pytest.raises(kv.ConnectionError):
        kv.Redis(host="10.9.9.9")


def test_ping_works_and_the_file_lives_in_the_data_folder(tmp_path):
    assert kv.Redis().ping() is True and (tmp_path / "data" / "kv.sqlite").exists()
