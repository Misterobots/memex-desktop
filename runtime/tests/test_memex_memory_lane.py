"""The palace lane: one thread for every upstream call, reads before writes, bounded write backlog."""
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from memex_memory.lane import LaneClosed, LaneFull, PalaceLane  # noqa: E402


@pytest.fixture
def lane():
    ln = PalaceLane(max_pending_writes=4)
    yield ln
    ln.close()


def test_every_call_runs_on_the_same_single_thread(lane):
    with ThreadPoolExecutor(8) as ex:
        futs = [ex.submit(lane.write if i % 2 else lane.read, lambda: threading.current_thread().name) for i in range(40)]
        names = {f.result() for f in futs}
    assert names == {"memex-palace"}


def test_calls_never_overlap(lane):
    """The property upstream needs: no two calls in flight at once, from any number of caller threads."""
    inflight, worst, lock = 0, 0, threading.Lock()

    def work():
        nonlocal inflight, worst
        with lock:
            inflight += 1
            worst = max(worst, inflight)
        time.sleep(0.002)
        with lock:
            inflight -= 1

    big = PalaceLane(max_pending_writes=100)
    try:
        with ThreadPoolExecutor(16) as ex:
            list(ex.map(lambda i: (big.write if i % 3 else big.read)(work), range(120)))
    finally:
        big.close()
    assert worst == 1


def test_results_and_arguments_come_back(lane):
    assert lane.read(lambda a, b=0: a + b, 2, b=3) == 5
    assert lane.write(lambda: "stored") == "stored"


def test_a_failing_call_reaches_its_caller_and_the_lane_keeps_serving(lane):
    def boom():
        raise ValueError("bad palace")

    with pytest.raises(ValueError, match="bad palace"):
        lane.write(boom)
    assert lane.read(lambda: 7) == 7
    assert lane.stats()["errors"] == 1


def test_a_search_overtakes_queued_writes(lane):
    release = threading.Event()
    order, olock = [], threading.Lock()

    def note(tag):
        with olock:
            order.append(tag)

    blocker = threading.Thread(target=lambda: lane.write(release.wait))
    blocker.start()
    time.sleep(0.1)                                  # the blocker now occupies the worker
    writers = [threading.Thread(target=lambda i=i: lane.write(note, f"w{i}")) for i in range(3)]
    [t.start() for t in writers]
    time.sleep(0.1)                                  # three writes are queued
    reader = threading.Thread(target=lambda: lane.read(note, "search"))
    reader.start()
    time.sleep(0.1)
    release.set()
    for t in [blocker, reader, *writers]:
        t.join(5)
    assert order[0] == "search", order
    assert sorted(order[1:]) == ["w0", "w1", "w2"]


def test_a_full_write_backlog_pushes_back_instead_of_growing(lane):
    release = threading.Event()
    threads = [threading.Thread(target=lambda: lane.write(release.wait)) for _ in range(4)]   # fills the 4 slots
    [t.start() for t in threads]
    time.sleep(0.15)
    assert lane.stats()["pending_writes"] == 4
    t0 = time.monotonic()
    with pytest.raises(LaneFull):
        lane.write(lambda: None, timeout=0.2)
    assert 0.15 < time.monotonic() - t0 < 1.5
    assert lane.stats()["rejected_full"] == 1
    release.set()
    [t.join(5) for t in threads]
    assert lane.write(lambda: "room again") == "room again"


def test_a_blocked_writer_goes_ahead_once_there_is_room(lane):
    release = threading.Event()
    holders = [threading.Thread(target=lambda: lane.write(release.wait)) for _ in range(4)]
    [t.start() for t in holders]
    time.sleep(0.15)
    done = []
    late = threading.Thread(target=lambda: done.append(lane.write(lambda: "ok")))
    late.start()
    time.sleep(0.2)
    assert not done                                   # waiting for room
    release.set()
    late.join(5)
    [t.join(5) for t in holders]
    assert done == ["ok"]


def test_a_call_that_timed_out_while_queued_is_skipped_not_run_late(lane):
    release = threading.Event()
    ran = []
    blocker = threading.Thread(target=lambda: lane.write(release.wait))
    blocker.start()
    time.sleep(0.1)
    with pytest.raises(LaneFull):
        lane.read(ran.append, "stale", timeout=0.1)
    release.set()
    blocker.join(5)
    assert lane.read(lambda: "after") == "after"
    assert ran == []
    assert lane.stats()["skipped_timed_out"] == 1


def test_closing_refuses_new_work_and_stops_the_thread(lane):
    assert lane.read(lambda: 1) == 1
    lane.close()
    with pytest.raises(LaneClosed):
        lane.read(lambda: 2)
    assert not any(t.name == "memex-palace" and t.is_alive() for t in threading.enumerate())


def test_an_unused_lane_costs_no_thread():
    before = threading.active_count()
    lanes = [PalaceLane() for _ in range(30)]
    assert threading.active_count() == before
    for ln in lanes:
        ln.close()


def test_readers_in_a_tight_loop_cannot_starve_the_writers():
    """Strict read priority hung every writer when two readers searched back to back; the bound prevents it."""
    ln = PalaceLane(max_pending_writes=16, max_reads_in_a_row=4)
    stop = threading.Event()

    def spin():
        while not stop.is_set():
            ln.read(time.sleep, 0.001)

    readers = [threading.Thread(target=spin, daemon=True) for _ in range(3)]
    [t.start() for t in readers]
    try:
        time.sleep(0.1)
        t0 = time.monotonic()
        for i in range(10):
            assert ln.write(lambda i=i: i, timeout=5) == i
        assert time.monotonic() - t0 < 4
    finally:
        stop.set()
        [t.join(2) for t in readers]
        ln.close()


def test_callers_waiting_when_the_lane_closes_are_told_not_left_hanging():
    ln = PalaceLane()
    release = threading.Event()
    seen = []
    blocker = threading.Thread(target=lambda: ln.write(release.wait))
    blocker.start()
    time.sleep(0.1)

    def waiter():
        try:
            ln.read(lambda: 1)
        except LaneClosed as e:
            seen.append(e)

    w = threading.Thread(target=waiter)
    w.start()
    time.sleep(0.1)
    closer = threading.Thread(target=ln.close)
    closer.start()
    time.sleep(0.1)
    release.set()
    for t in (closer, w, blocker):
        t.join(10)
    assert len(seen) == 1
