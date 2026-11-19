"""The harness code that used Redis, running on the local store: the one-task-at-a-time queue, the GPU mutex, the
event dispatcher, the one-time confirm tokens, and the repair daemon's alert queue."""
import json
import os
import sys
import threading
import time

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))
    for var in ("REDIS_HOST", "MAINTENANCE_QUEUE_REDIS_HOST"):
        monkeypatch.delenv(var, raising=False)


@pytest.fixture
def real_modules(monkeypatch):
    """Some other test modules replace utils.gpu_queue with a MagicMock in sys.modules at import time and never put it
    back, which would turn every lock in these tests into a truthy mock. Load the real ones, and restore afterwards."""
    import importlib
    for name in ("utils.gpu_queue", "coordination.live_repo_lock"):
        monkeypatch.delitem(sys.modules, name, raising=False)
    gq = importlib.import_module("utils.gpu_queue")
    tq = importlib.import_module("coordination.live_repo_lock")
    assert hasattr(gq, "LOCK_KEY"), "got a stub, not the real GPU queue"
    return gq, tq


def test_one_task_at_a_time_queue_holds_the_mount_and_hands_it_on_in_order(real_modules):
    tq = real_modules[1]
    tq.clear_all()
    assert tq.try_acquire("run-1", "proj") is True
    assert tq.try_acquire("run-2", "proj") is False                              # the mount is taken
    assert tq.try_acquire("run-3", "other-project") is True                      # another project is not blocked
    assert tq.enqueue("run-2", "proj") == 1 and tq.enqueue("run-4", "proj") == 2 and tq.enqueue("run-5", "proj") == 3
    assert tq.remove("run-4", "proj") is True and tq.remove("run-4", "proj") is False   # cancelled while waiting
    tq.release("run-2", "proj")                                                  # not the holder: nothing happens
    assert tq.try_acquire("run-9", "proj") is False
    tq.release("run-1", "proj")
    assert tq.pop_next("proj") == "run-2" and tq.pop_next("proj") == "run-5" and tq.pop_next("proj") is None
    assert tq.try_acquire("run-2", "proj") is True


def test_the_queue_lock_expires_on_its_own_so_a_crashed_holder_cannot_wedge_it(monkeypatch, real_modules):
    tq = real_modules[1]
    from memex_db import kv
    t = [5_000_000.0]
    monkeypatch.setattr(kv, "_now", lambda: t[0])
    assert tq.try_acquire("crashed", "proj") is True and tq.try_acquire("next", "proj") is False
    t[0] += tq.LIVE_REPO_LOCK_TTL + 1
    assert tq.try_acquire("next", "proj") is True


def test_the_gpu_mutex_serialises_two_users_and_is_released_afterwards(monkeypatch, real_modules):
    gq = real_modules[0]
    monkeypatch.setattr(gq, "_run_zone_switch", lambda context, current: None)         # skip the model-eviction HTTP calls
    inside, overlap, order = [0], [False], []

    def worker(name):
        with gq.request_lock("text", timeout=30):
            inside[0] += 1
            overlap[0] = overlap[0] or inside[0] > 1
            order.append(name)
            time.sleep(0.3)
            inside[0] -= 1

    ts = [threading.Thread(target=worker, args=(n,)) for n in ("a", "b", "c")]
    [t.start() for t in ts]; [t.join(60) for t in ts]
    assert sorted(order) == ["a", "b", "c"] and overlap[0] is False                    # never two at once
    assert gq.get_redis_client().get(gq.LOCK_KEY) is None                               # released
    assert gq.get_redis_client().get(gq.ZONE_KEY) == "text"                             # and it remembers which zone the GPU is in


def test_a_gpu_request_times_out_while_another_holds_the_lock(monkeypatch, real_modules):
    gq = real_modules[0]
    monkeypatch.setattr(gq, "_run_zone_switch", lambda context, current: None)
    gq.get_redis_client().set(gq.LOCK_KEY, "someone-else", ex=60)
    with pytest.raises(TimeoutError):
        with gq.request_lock("text", timeout=2):
            pass
    assert gq.get_redis_client().get(gq.LOCK_KEY) == "someone-else"                    # never released someone else's lock


def test_the_dispatcher_delivers_events_to_handlers_through_the_queue():
    pytest.importorskip("prometheus_client", reason="the dispatcher imports the harness metrics")
    pytest.importorskip("pynvml", reason="the dispatcher imports the GPU allocator")
    import dispatcher as d
    bus = d.dispatcher                  # the harness's one global dispatcher: its consumers are already reading the queues
    got, done = [], threading.Event()

    def handler(event):
        got.append(event)
        done.set()

    bus.register(d.EventType.USER_TASK, handler)
    bus.emit(d.Event(d.EventType.USER_TASK, {"task": "generate an image of a cat"}, source="test"))
    assert done.wait(15), "the event never reached its handler"
    assert got[0].payload["intent"] == "IMAGE" and got[0].payload["task"] == "generate an image of a cat" and got[0].source == "test"
    assert bus.redis_available is True and bus.redis.ping() is True


def test_an_event_injected_from_another_process_reaches_the_dispatcher_queue(tmp_path):
    """inject_task.py is a separate script: it must push into the same store the dispatcher reads."""
    import subprocess
    env = {**os.environ, "MEMEX_DATA_DIR": os.environ["MEMEX_DATA_DIR"], "PYTHONPATH": _AGENTS}
    out = subprocess.run([sys.executable, os.path.join(_AGENTS, "inject_task.py"), "a task from the command line"],
                         capture_output=True, text=True, env=env, timeout=60, cwd=_AGENTS)
    assert out.returncode == 0, out.stdout + out.stderr
    from memex_db import kv
    queues = [k for k in kv.Redis(decode_responses=True).keys("queue:*")]
    assert queues, "nothing was queued"
    raw = kv.Redis(decode_responses=True).lpop(queues[0])
    assert json.loads(raw)["payload"]["task"] == "a task from the command line"


def test_a_restart_request_from_mission_control_lands_on_the_repair_daemons_queue():
    from ops import actions
    from memex_db import kv
    assert actions.SYSTEM_ALERT_QUEUE
    src = open(os.path.join(_AGENTS, "ops", "actions.py"), encoding="utf-8").read()
    assert 'from memex_db import kv as redis' in src and "redis-turing" not in src
    r = kv.Redis(decode_responses=True)
    r.rpush(actions.SYSTEM_ALERT_QUEUE, json.dumps({"payload": {"alertname": "x", "action": "restart_container"}}))
    queue, raw = r.blpop(actions.SYSTEM_ALERT_QUEUE, timeout=2)                          # what auto_repair_daemon does
    assert json.loads(raw)["payload"]["action"] == "restart_container"


def test_the_media_job_store_uses_the_shared_store_instead_of_memory():
    import media_job_store as m
    m._REDIS_CLIENT, m._REDIS_UNAVAILABLE = None, False
    client = m._get_redis_client()
    assert client is not None and client.ping() is True
