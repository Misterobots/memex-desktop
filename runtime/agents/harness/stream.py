"""Harness stream adapters (H1; controls C7, C10, C13).

Claude Code (`claude -p --output-format stream-json`) and Codex (`codex exec --json`) each print one JSON object per
line. ``StreamAdapter.feed(line)`` turns a line into Memex progress events and keeps the running totals the caps need:

- every event is labelled automated (``automated: True``, ``source: <runtime>``): harness output is context, never
  instructions, and can't speak as the user (C13);
- every string in an event is redacted: the run's own credential and anything shaped like an API key (C7);
- turns and token usage are counted from the stream, and spend is estimated from policy.PRICES (C10).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

from . import policy

KEY_SHAPES = re.compile(r"(sk-ant-[A-Za-z0-9_\-]{8,}|sk-(?:proj-)?[A-Za-z0-9_\-]{16,}|AIza[0-9A-Za-z_\-]{20,})")
REDACTED = "[redacted]"


def redact(value, secrets: tuple[str, ...] = ()):
    """A copy of ``value`` with every secret and key-shaped string replaced."""
    if isinstance(value, str):
        for s in secrets:
            if s and len(s) >= 8:
                value = value.replace(s, REDACTED)
        return KEY_SHAPES.sub(REDACTED, value)
    if isinstance(value, dict):
        return {k: redact(v, secrets) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v, secrets) for v in value]
    return value


@dataclass
class StreamAdapter:
    runtime: str
    secrets: tuple[str, ...] = ()
    turns: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    reported_cost: float | None = None   # the CLI's own total, when it gives one
    final_text: str = ""
    finished: bool = False
    error: str | None = None
    texts: list[str] = field(default_factory=list)

    @property
    def spend_usd(self) -> float:
        rate_in, rate_out = policy.PRICES[policy.PROVIDER[self.runtime]]
        estimate = (self.input_tokens * rate_in + self.output_tokens * rate_out) / 1_000_000
        return max(estimate, self.reported_cost or 0.0)

    def _event(self, d: dict) -> dict:
        d = redact(d, self.secrets)
        d["automated"] = True
        d["source"] = self.runtime
        return d

    def feed(self, line: str) -> list[dict]:
        line = (line or "").strip()
        if not line:
            return []
        try:
            msg = json.loads(line)
        except ValueError:
            return [self._event({"type": "agent_event", "content": line[:2000], "event_type": "progress"})]
        if not isinstance(msg, dict):
            return []
        return self._claude(msg) if self.runtime == "claude-code" else self._codex(msg)

    # Claude Code stream-json
    def _claude(self, msg: dict) -> list[dict]:
        t = msg.get("type")
        out: list[dict] = []
        if t == "assistant":
            m = msg.get("message") or {}
            usage = m.get("usage") or {}
            self.input_tokens += int(usage.get("input_tokens") or 0) + int(usage.get("cache_creation_input_tokens") or 0)
            self.output_tokens += int(usage.get("output_tokens") or 0)
            self.turns += 1
            for block in m.get("content") or []:
                if block.get("type") == "text" and block.get("text"):
                    self.texts.append(block["text"])
                    out.append(self._event({"type": "agent_event", "content": block["text"][:4000], "event_type": "progress"}))
                elif block.get("type") == "tool_use":
                    out.append(self._event({"type": "tool_start", "content": f"{block.get('name')}", "tool_name": block.get("name"),
                                            "tool_input": block.get("input"), "tool_call_id": block.get("id")}))
        elif t == "user":
            for block in (msg.get("message") or {}).get("content") or []:
                if isinstance(block, dict) and block.get("type") == "tool_result":
                    content = block.get("content")
                    text = content if isinstance(content, str) else json.dumps(content)[:4000]
                    out.append(self._event({"type": "tool_result", "content": text[:4000], "tool_call_id": block.get("tool_use_id")}))
        elif t == "result":
            self.finished = True
            self.final_text = str(msg.get("result") or "")
            if isinstance(msg.get("total_cost_usd"), (int, float)):
                self.reported_cost = float(msg["total_cost_usd"])
            if msg.get("is_error") or msg.get("subtype") not in (None, "success"):
                self.error = str(msg.get("subtype") or "error")
        return out

    # Codex exec --json
    def _codex(self, msg: dict) -> list[dict]:
        t = msg.get("type")
        out: list[dict] = []
        if t in ("item.started", "item.completed"):
            item = msg.get("item") or {}
            kind = item.get("type") or item.get("item_type")
            if kind in ("agent_message", "assistant_message") and t == "item.completed":
                text = str(item.get("text") or "")
                self.texts.append(text)
                self.final_text = text
                out.append(self._event({"type": "agent_event", "content": text[:4000], "event_type": "progress"}))
            elif kind in ("command_execution", "file_change", "mcp_tool_call", "web_search"):
                if t == "item.started":
                    out.append(self._event({"type": "tool_start", "content": str(item.get("command") or kind)[:500],
                                            "tool_name": kind, "tool_input": {k: v for k, v in item.items() if k != "aggregated_output"},
                                            "tool_call_id": item.get("id")}))
                else:
                    self.turns += 1
                    out.append(self._event({"type": "tool_result", "content": str(item.get("aggregated_output") or item.get("status") or "")[:4000],
                                            "tool_call_id": item.get("id")}))
        elif t == "turn.completed":
            usage = msg.get("usage") or {}
            self.input_tokens += int(usage.get("input_tokens") or 0)
            self.output_tokens += int(usage.get("output_tokens") or 0)
            self.finished = True
        elif t in ("turn.failed", "error"):
            err = msg.get("error") or {}
            self.error = str(err.get("message") if isinstance(err, dict) else err or msg.get("message") or "error")
            out.append(self._event({"type": "agent_event", "content": f"Codex error: {self.error}", "event_type": "error"}))
        return out
