"""Embedding scheduler: one worker, two lanes, bounded backlog.

Why this exists. Embedding is the slowest step of every memory write (about 5 chunks a second on a
desktop CPU for the model we use), it already uses every core for a single call, and the machine is
shared with the user's other software. Letting many agents embed at once cannot make it faster; it
only oversubscribes the CPU and makes every caller slow. So:

  * ONE worker thread runs the model. Callers on any thread submit work and wait for the result.
  * Two lanes. A search question (priority 0) is served before any queued document work
    (priority 1). A question therefore waits for at most the batch currently running.
  * Document work is cut into small batches (bounded by an estimated token budget), so that
    "at most one batch" is a short wait, and is sorted by length first to cut padding waste.
  * The document backlog is bounded. When it is full, a writer blocks (back-pressure) instead of
    growing memory without limit or starving the machine. A caller may also give a timeout.

Pure Python, no model dependency: the function that actually embeds is injected.
"""
from __future__ import annotations

import itertools
import logging
import queue
import threading
import time
from concurrent.futures import Future
from typing import Callable, Optional, Sequence

logger = logging.getLogger("memex.memory.scheduler")

QUERY, DOCUMENT = 0, 1
# embed_fn(texts, is_query) -> one vector (sequence of floats) per text, same order
EmbedFn = Callable[[Sequence[str], bool], Sequence[Sequence[float]]]


class SchedulerClosed(RuntimeError):
    pass


class BacklogTimeout(TimeoutError):
    """The document backlog stayed full for longer than the caller was willing to wait."""


def _est_tokens(text: str) -> int:
    return max(1, len(text) // 4)


class EmbeddingScheduler:
    def __init__(
        self,
        embed_fn: EmbedFn,
        *,
        # Measured on the real model (THIRD_PARTY_REVIEW.md 3d): ~200-token chunks run fastest about one per
        # batch, one-line facts up to ~16 per batch; larger batches only add padding and memory pressure.
        max_batch_texts: int = 16,
        max_batch_tokens: int = 384,
        max_pending_docs: int = 256,
        name: str = "memex-embed",
    ) -> None:
        self._embed_fn = embed_fn
        self._max_batch_texts = max(1, max_batch_texts)
        self._max_batch_tokens = max(64, max_batch_tokens)
        self._max_pending_docs = max(1, max_pending_docs)
        self._jobs: "queue.PriorityQueue[tuple]" = queue.PriorityQueue()
        self._seq = itertools.count()
        self._cond = threading.Condition()
        self._pending_docs = 0
        self._closed = False
        self._stats = {"query_texts": 0, "doc_texts": 0, "batches": 0, "errors": 0, "max_query_wait_s": 0.0, "max_doc_wait_s": 0.0}
        # Started on first use: Chroma rebuilds embedding functions from their config many times per
        # operation (build_from_config); those throwaway instances must not each cost a thread.
        self._name = name
        self._worker: Optional[threading.Thread] = None

    # ── public ────────────────────────────────────────────────────────────────
    def embed_documents(self, texts: Sequence[str], timeout: Optional[float] = None) -> list:
        return self._submit(list(texts), DOCUMENT, timeout)

    def embed_queries(self, texts: Sequence[str], timeout: Optional[float] = None) -> list:
        return self._submit(list(texts), QUERY, timeout)

    def _ensure_worker(self) -> None:
        with self._cond:
            if self._closed:
                raise SchedulerClosed("embedding scheduler is closed")
            if self._worker is None:
                self._worker = threading.Thread(target=self._run, name=self._name, daemon=True)
                self._worker.start()

    def stats(self) -> dict:
        with self._cond:
            return {**self._stats, "pending_docs": self._pending_docs, "queued_batches": self._jobs.qsize()}

    def close(self) -> None:
        with self._cond:
            self._closed = True
            self._cond.notify_all()
        if self._worker is not None:
            self._jobs.put((-1, next(self._seq), None))   # wake the worker
            self._worker.join(timeout=5)

    # ── internals ─────────────────────────────────────────────────────────────
    def _batches(self, order: list, texts: list, is_query: bool) -> list:
        if is_query:                       # questions are short; keep them in one job so they stay fast
            return [order]
        out, cur, cur_tokens = [], [], 0
        for i in order:
            t = _est_tokens(texts[i])
            if cur and (len(cur) >= self._max_batch_texts or cur_tokens + t > self._max_batch_tokens):
                out.append(cur); cur, cur_tokens = [], 0
            cur.append(i); cur_tokens += t
        if cur:
            out.append(cur)
        return out

    def _submit(self, texts: list, priority: int, timeout: Optional[float]) -> list:
        if not texts:
            return []
        is_query = priority == QUERY
        self._ensure_worker()
        deadline = None if timeout is None else time.monotonic() + timeout
        if not is_query:
            self._reserve(len(texts), deadline)
        try:
            # shortest first: batches of similar length waste the least padding
            order = sorted(range(len(texts)), key=lambda i: len(texts[i])) if not is_query else list(range(len(texts)))
            futures = []
            enqueued_at = time.monotonic()
            for batch in self._batches(order, texts, is_query):
                fut: Future = Future()
                futures.append((batch, fut))
                with self._cond:
                    if self._closed:
                        raise SchedulerClosed("embedding scheduler is closed")
                self._jobs.put((priority, next(self._seq), (batch, [texts[i] for i in batch], is_query, fut, enqueued_at)))
            results: list = [None] * len(texts)
            for batch, fut in futures:
                remaining = None if deadline is None else max(0.0, deadline - time.monotonic())
                vecs = fut.result(timeout=remaining)
                for i, v in zip(batch, vecs):
                    results[i] = v
            return results
        finally:
            if not is_query:
                self._release(len(texts))

    def _reserve(self, n: int, deadline: Optional[float]) -> None:
        with self._cond:
            while True:
                if self._closed:
                    raise SchedulerClosed("embedding scheduler is closed")
                # an oversized submission is admitted alone, so it can never wait forever on itself
                if self._pending_docs == 0 or self._pending_docs + n <= self._max_pending_docs:
                    self._pending_docs += n
                    return
                wait = None if deadline is None else deadline - time.monotonic()
                if wait is not None and wait <= 0:
                    raise BacklogTimeout(f"embedding backlog full ({self._pending_docs} pending)")
                self._cond.wait(timeout=wait)

    def _release(self, n: int) -> None:
        with self._cond:
            self._pending_docs = max(0, self._pending_docs - n)
            self._cond.notify_all()

    def _run(self) -> None:
        while True:
            priority, _, payload = self._jobs.get()
            if payload is None:
                return
            batch, texts, is_query, fut, enqueued_at = payload
            waited = time.monotonic() - enqueued_at
            try:
                if fut.cancelled():
                    continue
                vecs = self._embed_fn(texts, is_query)
                if len(vecs) != len(texts):
                    raise RuntimeError(f"embedder returned {len(vecs)} vectors for {len(texts)} texts")
                fut.set_result(vecs)
            except BaseException as e:   # noqa: BLE001 — surface everything to the caller, keep the worker alive
                with self._cond:
                    self._stats["errors"] += 1
                fut.set_exception(e)
                logger.warning("embedding batch failed: %s", e)
            finally:
                with self._cond:
                    self._stats["batches"] += 1
                    self._stats["query_texts" if is_query else "doc_texts"] += len(texts)
                    key = "max_query_wait_s" if is_query else "max_doc_wait_s"
                    self._stats[key] = max(self._stats[key], waited)
