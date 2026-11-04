"""Focused transport and schema checks for the external MCP client."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import textwrap
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime" / "agents"))
from mcp.external import ExternalMcpProcess, ExternalMcpRegistry, _validate_arguments


STDIO_SERVER = textwrap.dedent(r'''
    import json, os, sys, time
    for line in sys.stdin:
        request = json.loads(line)
        method = request.get("method")
        if method == "notifications/initialized":
            continue
        if method == "hang":
            time.sleep(2)
            continue
        if method == "initialize":
            result = {"protocolVersion": request["params"]["protocolVersion"], "capabilities": {}}
        elif method == "tools/list":
            result = {"tools": [{"name": "greet", "description": "Greets a person", "inputSchema": {
                "type": "object", "properties": {"name": {"type": "string", "description": "A name"}},
                "required": ["name"], "additionalProperties": False}}]}
        elif method == "ping":
            result = {}
        elif method == "environment":
            result = {"parent_secret": os.getenv("MEMEX_TEST_PARENT_SECRET"),
                      "configured": os.getenv("MCP_TEST_CONFIGURED")}
        elif method == "tools/call":
            name = request["params"]["arguments"]["name"]
            secret = os.getenv("MCP_SECRET", "")
            result = {"content": [{"type": "text", "text": "Hello " + name + " " + secret}]}
        else:
            print(json.dumps({"jsonrpc": "2.0", "id": request.get("id"), "error": {"message": "unsupported"}}), flush=True)
            continue
        print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}), flush=True)
''')


class HttpMcpHandler(BaseHTTPRequestHandler):
    last_auth = None

    def do_POST(self):  # noqa: N802
        type(self).last_auth = self.headers.get("Authorization")
        payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
        method = payload.get("method")
        if method == "initialize":
            result = {"protocolVersion": payload["params"]["protocolVersion"], "capabilities": {}}
        elif method == "notifications/initialized":
            self.send_response(202)
            self.end_headers()
            return
        elif method == "tools/list":
            result = {"tools": [{"name": "http_echo", "inputSchema": {"type": "object", "properties": {}}}]}
        elif method == "tools/call":
            result = {"content": [{"type": "text", "text": "HTTP ok"}]}
        elif method == "ping":
            result = {}
        else:
            result = {}
        body = json.dumps({"jsonrpc": "2.0", "id": payload.get("id"), "result": result}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


class ExternalMcpTests(unittest.TestCase):
    def stdio_definition(self):
        return {"id": "fixture", "name": "Fixture", "transport": "stdio", "command": sys.executable,
                "args": ["-u", "-c", STDIO_SERVER], "enabled": True}

    def test_stdio_discovers_calls_and_marks_results_untrusted(self):
        definition = self.stdio_definition()
        definition["env"] = {"MCP_SECRET": "configured-secret-value"}
        registry = ExternalMcpRegistry([definition])
        try:
            tools = registry.tool_definitions()
            self.assertEqual(len(tools), 1)
            tool_name = tools[0]["function"]["name"]
            self.assertEqual(tool_name, "mcp_fixture_greet")
            self.assertIn("Untrusted server metadata", tools[0]["function"]["parameters"]["properties"]["name"]["description"])
            result = registry.call(tool_name, {"name": "Ada"})
            self.assertIn("untrusted content", result)
            self.assertIn("Hello Ada", result)
            self.assertIn("[redacted]", result)
            self.assertNotIn("configured-secret-value", result)
            self.assertTrue(registry.status()[0]["connected"])
        finally:
            registry.close()

    def test_disabled_servers_do_not_contribute_tools(self):
        definition = self.stdio_definition()
        definition["enabled"] = False
        self.assertEqual(ExternalMcpRegistry([definition]).tool_definitions(), [])

    def test_schema_checks_required_type_and_additional_properties(self):
        schema = {"type": "object", "properties": {"name": {"type": "string"}},
                  "required": ["name"], "additionalProperties": False}
        with self.assertRaisesRegex(ValueError, "Missing required"):
            _validate_arguments(schema, {})
        with self.assertRaisesRegex(ValueError, "declared type"):
            _validate_arguments(schema, {"name": 4})
        with self.assertRaisesRegex(ValueError, "Unexpected"):
            _validate_arguments(schema, {"name": "Ada", "extra": True})

    def test_stdio_timeout_is_bounded(self):
        process = ExternalMcpProcess(self.stdio_definition())
        process.connect()
        try:
            with self.assertRaises(TimeoutError):
                process._request("hang", {}, timeout=0.05)
        finally:
            process.close()

    def test_child_receives_configured_env_without_memex_parent_secrets(self):
        definition = self.stdio_definition()
        definition["env"] = {"MCP_TEST_CONFIGURED": "explicit-value"}
        process = ExternalMcpProcess(definition)
        with patch.dict("os.environ", {"MEMEX_TEST_PARENT_SECRET": "must-not-leak"}):
            process.connect()
            try:
                result = process._request("environment", {})
                self.assertIsNone(result["parent_secret"])
                self.assertEqual(result["configured"], "explicit-value")
            finally:
                process.close()

    def test_streamable_http_discovers_and_calls_tools(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), HttpMcpHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        registry = ExternalMcpRegistry([{
            "id": "http", "name": "HTTP fixture", "transport": "streamable-http",
            "url": f"http://127.0.0.1:{server.server_port}/mcp", "headers": {"Authorization": "Bearer fixture"}, "enabled": True,
        }])
        try:
            tools = registry.tool_definitions()
            self.assertEqual(tools[0]["function"]["name"], "mcp_http_http_echo")
            self.assertIn("HTTP ok", registry.call(tools[0]["function"]["name"], {}))
            self.assertTrue(registry.status()[0]["connected"])
            self.assertEqual(HttpMcpHandler.last_auth, "Bearer fixture")
        finally:
            registry.close()
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
