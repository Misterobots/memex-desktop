"""Small Code telemetry boundary; external exporters are opt-in and lazy loaded."""
import asyncio
import functools
import logging
import os
import uuid
from typing import Protocol

log = logging.getLogger("dev_harness.tracing")

class TraceSink(Protocol):
    enabled: bool
    def record(self, chunk): ...
    def finish(self, outcome: str): ...
    def flush(self): ...

class NullTrace:
    enabled = False
    def record(self, chunk): pass
    def finish(self, outcome): pass
    def flush(self): pass

def CodeTrace(run_id, client=None) -> TraceSink:
    # Local journals/logs continue independently. Credentials alone do not opt
    # a Code session into an external exporter.
    exporter = os.getenv("MEMEX_TRACE_EXPORTER", "none").strip().lower()
    if client is None and exporter != "langfuse":
        if exporter != "none":
            log.warning("[code_trace] run=%s exporter=unsupported local_diagnostics=active", run_id)
        else:
            log.info("[code_trace] run=%s exporter=none local_diagnostics=active", run_id)
        return NullTrace()
    from dev_harness.telemetry.langfuse_exporter import LangfuseTrace
    return LangfuseTrace(run_id, client)


def trace_code_run(method):
    @functools.wraps(method)
    async def wrapped(self, *args, **kwargs):
        trace = CodeTrace(kwargs.get("trace_id") or uuid.uuid4().hex)
        outcome = "complete"
        try:
            async for chunk in method(self, *args, **kwargs):
                if trace.enabled:
                    trace.record(chunk)
                yield chunk
        except (asyncio.CancelledError, GeneratorExit):
            outcome = "cancelled"
            raise
        except Exception:
            outcome = "error"
            raise
        finally:
            trace.finish(outcome)
            if trace.enabled:
                try:
                    await asyncio.wait_for(asyncio.to_thread(trace.flush), timeout=5)
                except Exception as error:
                    log.warning("[code_trace] flush_unconfirmed=%s", type(error).__name__)
    return wrapped
