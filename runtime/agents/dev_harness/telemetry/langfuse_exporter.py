"""Optional Langfuse exporter. Loaded only by explicit selection or tests."""
import hashlib
import logging
import os

log = logging.getLogger("dev_harness.telemetry.langfuse")

class LangfuseTrace:
    def __init__(self, run_id, client=None):
        self.client, self.root = client, None
        self.pending = {}
        self.failed = False
        self.run_id = run_id
        try:
            if client is None:
                if os.getenv("LANGFUSE_ENABLED", "true").lower() in {"false", "0", "no"} or not os.getenv("LANGFUSE_SECRET_KEY"):
                    log.info("[code_trace] run=%s export=disabled_or_unconfigured", run_id)
                    return
                from langfuse import get_client
                self.client = get_client()
            self.root = self.client.start_observation(name="memex.code", as_type="agent",
                trace_context={"trace_id": hashlib.sha256(run_id.encode()).hexdigest()[:32]},
                metadata={"runtime_run_id": run_id, "content_capture": False})
        except Exception as error:
            self.root = None
            log.warning("[code_trace] run=%s export=unavailable error=%s", run_id, type(error).__name__)

    def record(self, chunk):
        if not self.root:
            return
        try:
            data = chunk.data if isinstance(chunk.data, dict) else {}
            if chunk.type == "tool_start":
                key = chunk.tool_call_id or "unknown"
                self.pending[key] = self.root.start_observation(name="tool." + (chunk.tool_name or "unknown"), as_type="tool", metadata={"call_id": key})
            elif chunk.type == "tool_result":
                span = self.pending.pop(chunk.tool_call_id or "unknown", None)
                if span:
                    span.update(metadata={"output_characters": len(chunk.content or "")})
                    span.end()
            elif chunk.type == "model_metadata":
                safe = {key: data[key] for key in ("actual_model", "provider", "done_reason", "stream_complete", "eval_count", "prompt_eval_count") if key in data}
                self.root.start_observation(name="solver.result", as_type="generation", metadata=safe).end()
            elif data.get("type") in {"process_verdict", "reward", "generation_rejected", "verifier_unavailable"}:
                safe = {key: data[key] for key in ("type", "stage", "decision", "turn", "reward", "score", "passed", "evidence_ids") if key in data}
                self.root.start_observation(name="code." + str(data["type"]), as_type="span", metadata=safe).end()
                value = data.get("reward", data.get("score"))
                if isinstance(value, (int, float)):
                    self.root.score(name="code." + str(data.get("stage", "process")), value=float(value), data_type="NUMERIC")
            elif chunk.type == "error":
                self.failed = True
        except Exception as error:
            log.warning("[code_trace] run=%s event_export_error=%s", self.run_id, type(error).__name__)

    def finish(self, outcome):
        if not self.root:
            return
        try:
            for span in self.pending.values():
                span.update(metadata={"interrupted": True})
                span.end()
            self.pending.clear()
            self.root.update(metadata={"runtime_run_id": self.run_id, "outcome": "error" if self.failed else outcome})
            self.root.end()
            log.info("[code_trace] run=%s export=queued outcome=%s", self.run_id, outcome)
        except Exception as error:
            log.warning("[code_trace] run=%s finish_error=%s", self.run_id, type(error).__name__)


    @property
    def enabled(self):
        return self.root is not None

    def flush(self):
        if self.client and self.root:
            self.client.flush()
