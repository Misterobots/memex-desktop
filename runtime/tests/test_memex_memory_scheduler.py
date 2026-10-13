"""The embedding scheduler's promises: one model call at a time, questions before documents,
a bounded backlog, order preserved, errors surfaced, and a worker that survives them."""
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from memex_memory.scheduler import BacklogTimeout, EmbeddingScheduler, SchedulerClosed  # noqa: E402


class Recorder:
    """A fake model: sleeps per text, records every call, and checks it is never re-entered."""

    def __init__(self, per_text=0.01, gate: threading.Event | None = None):
        self.per_text, self.gate = per_text, gate
        self.calls: list[tuple[float, bool, list[str]]] = []
        self.active = 0
        self.max_active = 0
        self.lock = threading.Lock()

    def __call__(self, texts, is_query):
        with self.lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            if self.gate is not None:
                self.gate.wait(timeout=5)
            time.sleep(self.per_text * len(texts))
            self.calls.append((time.monotonic(), is_query, list(texts)))
            return [[float(len(t)), 1.0] for t in texts]
        finally:
            with self.lock:
                self.active -= 1


@pytest.fixture
def make():
    made = []

    def _make(fn, **kw):
        s = EmbeddingScheduler(fn, **kw)
        made.append(s)
        return s

    yield _make
    for s in made:
        s.close()


def test_results_come_back_in_input_order_whatever_the_batching(make):
    s = make(Recorder(0.001), max_batch_texts=3)
    texts = ["x" * n for n in (50, 5, 500, 20, 1, 300, 80)]
    out = s.embed_documents(texts)
    assert [v[0] for v in out] == [float(len(t)) for t in texts]


def test_documents_are_batched_shortest_first_to_cut_padding(make):
    rec = Recorder(0.001)
    s = make(rec, max_batch_texts=2)
    s.embed_documents(["a" * 400, "b" * 10, "c" * 200, "d" * 20])
    lengths = [[len(t) for t in texts] for _, _, texts in rec.calls]
    assert lengths == [[10, 20], [200, 400]]


def test_the_model_is_never_run_by_two_threads_at_once(make):
    rec = Recorder(0.002)
    s = make(rec, max_batch_texts=4, max_pending_docs=1000)
    with ThreadPoolExecutor(16) as ex:
        futs = [ex.submit(s.embed_documents, [f"doc {i}-{j}" for j in range(6)]) for i in range(16)]
        results = [f.result(timeout=20) for f in futs]
    assert rec.max_active == 1
    assert all(len(r) == 6 for r in results)


def test_each_caller_gets_its_own_results_under_contention(make):
    s = make(Recorder(0.001), max_batch_texts=3, max_pending_docs=1000)

    def work(i):
        texts = [("z" * (i + 1)) + str(j) for j in range(5)]
        return texts, s.embed_documents(texts)

    with ThreadPoolExecutor(12) as ex:
        for texts, vecs in ex.map(work, range(12)):
            assert [v[0] for v in vecs] == [float(len(t)) for t in texts]


def test_a_question_overtakes_queued_document_work(make):
    rec = Recorder(0.03)
    s = make(rec, max_batch_texts=2, max_pending_docs=1000)
    done = {}

    def bulk():
        s.embed_documents([f"document number {i}" for i in range(40)])   # 20 batches of ~60 ms
        done["docs"] = time.monotonic()

    t = threading.Thread(target=bulk)
    t.start()
    time.sleep(0.15)                       # the bulk job is well under way
    asked = time.monotonic()
    s.embed_queries(["what changed?"])
    answered = time.monotonic()
    t.join(timeout=20)

    assert answered - asked < 0.4, "a question should wait for at most the batch already running"
    assert answered < done["docs"], "and it should be served before the backlog drains"
    assert s.stats()["max_query_wait_s"] < 0.4


def test_a_full_backlog_makes_a_writer_wait_and_then_time_out(make):
    gate = threading.Event()
    s = make(Recorder(0.0, gate=gate), max_batch_texts=2, max_pending_docs=4)
    first = threading.Thread(target=lambda: s.embed_documents(["a", "b", "c", "d"]))
    first.start()
    time.sleep(0.1)                        # backlog is now full and the model is held on the gate
    with pytest.raises(BacklogTimeout):
        s.embed_documents(["e"], timeout=0.15)
    gate.set()
    first.join(timeout=5)
    assert s.embed_documents(["e"], timeout=5) and s.stats()["pending_docs"] == 0


def test_an_oversized_submission_is_admitted_alone_not_deadlocked(make):
    s = make(Recorder(0.0), max_batch_texts=4, max_pending_docs=3)
    assert len(s.embed_documents([f"t{i}" for i in range(20)], timeout=5)) == 20


def test_a_failing_batch_reaches_the_caller_and_the_worker_survives(make):
    calls = {"n": 0}

    def flaky(texts, is_query):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("model blew up")
        return [[1.0] for _ in texts]

    s = make(flaky)
    with pytest.raises(RuntimeError, match="blew up"):
        s.embed_documents(["boom"])
    assert s.embed_documents(["fine"]) == [[1.0]]
    assert s.stats()["errors"] == 1


def test_a_wrong_vector_count_is_an_error_not_a_silent_misalignment(make):
    s = make(lambda texts, q: [[1.0]])
    with pytest.raises(RuntimeError, match="returned 1 vectors for 2 texts"):
        s.embed_documents(["a", "b"])


def test_after_close_new_work_is_refused(make):
    s = make(Recorder(0.0))
    s.close()
    with pytest.raises(SchedulerClosed):
        s.embed_documents(["late"])


def test_empty_input_is_free(make):
    rec = Recorder(0.0)
    s = make(rec)
    assert s.embed_documents([]) == [] and s.embed_queries([]) == [] and rec.calls == []


def test_an_unused_scheduler_costs_no_thread():
    """Chroma rebuilds embedding functions from config many times per operation; those copies never embed."""
    import threading
    before = threading.active_count()
    scheds = [EmbeddingScheduler(lambda texts, q: [[0.0]] * len(texts)) for _ in range(50)]
    assert threading.active_count() == before
    assert scheds[0].embed_documents(["x"]) == [[0.0]]      # first use starts the worker
    assert threading.active_count() == before + 1
    for s in scheds:
        s.close()
