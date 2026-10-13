"""The palace lane: every call into upstream MemPalace runs on ONE thread, reads before writes.

Why. Measured in THIRD_PARTY_REVIEW.md 3d: upstream rebuilds its Chroma client after almost every write
(it reads its own write as "another process changed the database"), and two threads doing that at once
deadlock. So upstream is never called from two threads. This lane is that one thread.

  * Searches run ahead of queued writes: a question waits for at most the call in progress, never for the
    whole write backlog. Bounded, not strict: after ``max_reads_in_a_row`` searches while a write is waiting,
    one write goes through, so a busy reader cannot starve the writers (a test with two readers searching in a
    tight loop hung every writer under strict priority).
  * Writes are bounded. When ``max_pending_writes`` are already waiting, a further writer blocks
    (back-pressure) until there is room, or gives up after its own timeout with ``LaneFull``, so a burst of
    agents cannot grow memory without limit or starve the machine.
  * A caller's ``timeout`` covers waiting for room plus waiting for the result. A call that timed out while
    still queued is skipped rather than run late; one already running is allowed to finish.
  * An exception in a call goes to that caller; the lane keeps serving.

Pure Python, no upstream dependency: it runs whatever callable it is handed.
"""
from __future__ import annotations

import logging
import threading
from collections import deque
import time
from concurrent.futures import Future, TimeoutError as FutureTimeout
from typing import Any, Callable, Optional

logger = logging.getLogger("memex.memory.lane")

READ, WRITE = 0, 1


class LaneClosed(RuntimeError):
    pass


class LaneFull(TimeoutError):
    """The write backlog stayed full (or the call was not answered) for longer than the caller would wait."""


class PalaceLane:
    def __init__(self, *, max_pending_writes: int = 64, max_reads_in_a_row: int = 8, name: str = "memex-palace") -> None:
        self._max_pending_writes = max(1, max_pending_writes)
        self._max_reads_in_a_row = max(1, max_reads_in_a_row)
        self._name = name
        self._jobs = {READ: deque(), WRITE: deque()}
        self._read_streak = 0
        self._cond = threading.Condition()
        self._pending_writes = 0
        self._closed = False
        self._worker: Optional[threading.Thread] = None
        self._stats = {"reads": 0, "writes": 0, "errors": 0, "skipped_timed_out": 0, "rejected_full": 0,
                       "max_read_wait_s": 0.0, "max_write_wait_s": 0.0}

    # ── public ────────────────────────────────────────────────────────────────
    def read(self, fn: Callable[..., Any], *args: Any, timeout: Optional[float] = None, **kwargs: Any) -> Any:
        return self._submit(READ, fn, args, kwargs, timeout)

    def write(self, fn: Callable[..., Any], *args: Any, timeout: Optional[float] = None, **kwargs: Any) -> Any:
        return self._submit(WRITE, fn, args, kwargs, timeout)

    def stats(self) -> dict:
        with self._cond:
            return {**self._stats, "pending_writes": self._pending_writes, "queued": len(self._jobs[READ]) + len(self._jobs[WRITE])}

    def close(self) -> None:
        with self._cond:
            self._closed = True
            self._cond.notify_all()
            worker = self._worker
        if worker is not None:
            worker.join(timeout=5)

    # ── internals ─────────────────────────────────────────────────────────────
    def _start_worker(self) -> None:
        with self._cond:
            if self._closed:
                raise LaneClosed("palace lane is closed")
            if self._worker is None:
                self._worker = threading.Thread(target=self._run, name=self._name, daemon=True)
                self._worker.start()

    def _submit(self, priority: int, fn: Callable, args: tuple, kwargs: dict, timeout: Optional[float]) -> Any:
        self._start_worker()
        deadline = None if timeout is None else time.monotonic() + timeout
        if priority == WRITE:
            self._reserve_write(deadline)
        fut: Future = Future()
        cancelled = threading.Event()
        with self._cond:
            if self._closed:
                if priority == WRITE:
                    self._pending_writes = max(0, self._pending_writes - 1)
                raise LaneClosed("palace lane is closed")
            self._jobs[priority].append((fn, args, kwargs, fut, cancelled, time.monotonic(), priority))
            self._cond.notify_all()
        try:
            remaining = None if deadline is None else max(0.0, deadline - time.monotonic())
            return fut.result(timeout=remaining)
        except FutureTimeout:
            cancelled.set()      # still queued -> the worker skips it; already running -> it finishes unobserved
            raise LaneFull("the palace did not answer in time") from None

    def _reserve_write(self, deadline: Optional[float]) -> None:
        with self._cond:
            while True:
                if self._closed:
                    raise LaneClosed("palace lane is closed")
                if self._pending_writes < self._max_pending_writes:
                    self._pending_writes += 1
                    return
                wait = None if deadline is None else deadline - time.monotonic()
                if wait is not None and wait <= 0:
                    self._stats["rejected_full"] += 1
                    raise LaneFull(f"{self._pending_writes} writes already waiting for the palace")
                self._cond.wait(timeout=wait)

    def _release_write(self) -> None:
        with self._cond:
            self._pending_writes = max(0, self._pending_writes - 1)
            self._cond.notify_all()

    def _next_job(self):
        """Block for the next job (reads first, bounded); None once closed."""
        with self._cond:
            while True:
                if self._closed:
                    for q in self._jobs.values():          # nobody will run these: tell their callers
                        while q:
                            job = q.popleft()
                            job[3].set_exception(LaneClosed("palace lane is closed"))
                    return None
                reads, writes = self._jobs[READ], self._jobs[WRITE]
                if reads and (not writes or self._read_streak < self._max_reads_in_a_row):
                    self._read_streak = self._read_streak + 1 if writes else 0
                    return reads.popleft()
                if writes:
                    self._read_streak = 0
                    return writes.popleft()
                self._cond.wait()

    def _run(self) -> None:
        while True:
            payload = self._next_job()
            if payload is None:
                return
            fn, args, kwargs, fut, cancelled, enqueued_at, priority = payload
            waited = time.monotonic() - enqueued_at
            try:
                if cancelled.is_set():
                    with self._cond:
                        self._stats["skipped_timed_out"] += 1
                    continue
                try:
                    fut.set_result(fn(*args, **kwargs))
                except BaseException as e:   # noqa: BLE001 — hand every failure to the caller, keep serving
                    with self._cond:
                        self._stats["errors"] += 1
                    fut.set_exception(e)
                    logger.warning("palace call failed: %s", e)
            finally:
                if priority == WRITE:
                    self._release_write()
                with self._cond:
                    key = "reads" if priority == READ else "writes"
                    self._stats[key] += 1
                    wait_key = "max_read_wait_s" if priority == READ else "max_write_wait_s"
                    self._stats[wait_key] = max(self._stats[wait_key], waited)
