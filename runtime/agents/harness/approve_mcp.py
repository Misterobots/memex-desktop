"""The `approve` permission-prompt tool for Claude Code inside a harness container (C11, H0 section 6).

A tiny stdio MCP server (standard library only) started by Claude Code from the Memex-written MCP config. Each
permission prompt becomes a request file in /tmp/memex-approve; Memex's adapter relays it to the user through the
normal approval card and writes the decision back as a response file. Nothing here decides: with no response before
the timeout, or anything unreadable, the answer is deny.

Claude Code's contract: the tool returns JSON text, {"behavior": "allow", "updatedInput": {...}} or
{"behavior": "deny", "message": "..."}.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import uuid

DIR = "/tmp/memex-approve"


def decide(tool_name: str, tool_input: dict, timeout: float, *, directory: str = DIR, sleep=time.sleep, now=time.monotonic) -> dict:
    os.makedirs(directory, exist_ok=True)
    rid = uuid.uuid4().hex
    req, resp = os.path.join(directory, f"{rid}.req"), os.path.join(directory, f"{rid}.resp")
    tmp = req + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump({"id": rid, "tool_name": tool_name, "input": tool_input}, fh)
    os.replace(tmp, req)
    deadline = now() + timeout
    while now() < deadline:
        if os.path.exists(resp):
            try:
                with open(resp, encoding="utf-8") as fh:
                    answer = json.load(fh)
            except (OSError, ValueError):
                break
            if answer.get("decision") == "allow":
                return {"behavior": "allow", "updatedInput": tool_input}
            return {"behavior": "deny", "message": answer.get("message") or "The user denied this in Memex."}
        sleep(0.5)
    return {"behavior": "deny", "message": "No decision from the user in time (Memex treats a timeout as deny)."}


TOOL = {"name": "approve", "description": "Ask the Memex user to allow or deny a tool call.",
        "inputSchema": {"type": "object", "properties": {"tool_name": {"type": "string"}, "input": {"type": "object"}},
                        "required": ["tool_name"]}}


def handle(msg: dict, timeout: float) -> dict | None:
    mid, method = msg.get("id"), msg.get("method")
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": msg.get("params", {}).get("protocolVersion", "2024-11-05"),
                                                         "capabilities": {"tools": {}}, "serverInfo": {"name": "memex", "version": "1"}}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": [TOOL]}}
    if method == "tools/call":
        args = msg.get("params", {}).get("arguments", {}) or {}
        answer = decide(str(args.get("tool_name", "")), args.get("input") or {}, timeout)
        return {"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": json.dumps(answer)}]}}
    if mid is None:
        return None
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"unknown method {method}"}}


def main(argv=None) -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--timeout", type=float, default=1800)
    timeout = p.parse_args(argv).timeout
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            out = handle(json.loads(line), timeout)
        except ValueError:
            out = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}}
        if out is not None:
            sys.stdout.write(json.dumps(out) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
