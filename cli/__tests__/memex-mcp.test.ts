/** Plan I3: `memex mcp` handshake, tools/list and proxied calls against a mock bridge, as a real stdio process. */
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const KEY = "k".repeat(43);
const BIN = resolve(__dirname, "..", "..", "bin", "memex.js");
let server: Server | undefined;
let dir = "";
const seen: Array<{ url: string; body: string }> = [];

async function bridge(): Promise<string> {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    seen.push({ url: req.url!, body });
    if (req.headers.authorization !== `Bearer ${KEY}`) { res.writeHead(401).end("{}"); return; }
    const json = req.url === "/v1/tasks" && req.method === "POST" ? { coordination_id: "coord-new" }
      : req.url === "/v1/tasks/coord-a" ? { run: { coordination_id: "coord-a", status: "running", session_id: "s-a" }, workers: [] }
      : req.url === "/api/v1/experts/consult" ? { result: "CONSULT consult-1a2b3c4d with Tax\nASSESSMENT: VAT applies.", consult_id: "consult-1a2b3c4d", status: "answered" }
      : { ok: true };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(json));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const lock = join(dir, "runtime.lock");
  writeFileSync(lock, JSON.stringify({ format: "memex-runtime-lock/1", pid: process.pid, app_pid: process.pid, port: 1, version: "9.9.9",
    bridge_port: (server.address() as { port: number }).port, secret_ref: "s", started_at: "t" }));
  return lock;
}

/** Run `memex mcp`, send the messages, and collect one response per request (by id). */
function session(env: Record<string, string>, messages: unknown[]): Promise<Map<number, any>> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [BIN, "mcp"], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    const out = new Map<number, any>();
    const want = messages.filter((m: any) => m.id !== undefined).length;
    let buf = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error(`timed out; got ${[...out.keys()]}`)); }, 15000);
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (line.trim()) { const msg = JSON.parse(line); out.set(msg.id, msg); }
      }
      if (out.size >= want) { clearTimeout(timer); child.stdin.end(); }
    });
    child.on("exit", () => { clearTimeout(timer); resolvePromise(out); });
    for (const m of messages) child.stdin.write(JSON.stringify(m) + "\n");
  });
}

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
const INITIALIZED = { jsonrpc: "2.0", method: "notifications/initialized" };

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "memex-mcp-")); seen.length = 0; });
afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("memex mcp", () => {
  it("completes the handshake and lists its tools, without hive.* proxies", async () => {
    const res = await session({ MEMEX_LOCK: join(dir, "none.lock") }, [INIT, INITIALIZED, { jsonrpc: "2.0", id: 2, method: "tools/list" }]);
    expect(res.get(1).result).toMatchObject({ protocolVersion: "2024-11-05", serverInfo: { name: "memex" }, capabilities: { tools: {} } });
    const names = res.get(2).result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["memex_run_start", "memex_run_status", "memex_steer", "memex_queue_list",
      "memex_queue_show", "memex_consult_expert", "memex_swarm"]));
    expect(names.some((n: string) => n.startsWith("hive."))).toBe(false);
  }, 20000);

  it("proxies calls to the running Memex", async () => {
    const lock = await bridge();
    const res = await session({ MEMEX_LOCK: lock, MEMEX_CLI_KEY: KEY }, [INIT, INITIALIZED,
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "memex_run_start", arguments: { goal: "Add a login page" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memex_steer", arguments: { run_id: "coord-a", message: "use sessions" } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "memex_consult_expert", arguments: { expert: "tax", question: "VAT?" } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "memex_steer", arguments: { run_id: "coord-a" } } },
    ]);
    expect(res.get(2).result.structuredContent).toEqual({ coordination_id: "coord-new" });
    expect(JSON.parse(seen.find((s) => s.url === "/v1/tasks")!.body)).toEqual({ prompt: "Add a login page" });
    expect(JSON.parse(seen.find((s) => s.url === "/api/v1/dev/steer")!.body)).toEqual({ session_id: "s-a", message: "use sessions" });
    expect(res.get(4).result.content[0].text).toContain("ASSESSMENT: VAT applies.");
    expect(res.get(5).result).toMatchObject({ isError: true, content: [{ text: "Missing message." }] });
  }, 20000);

  it("says Memex is not running instead of starting it", async () => {
    const res = await session({ MEMEX_LOCK: join(dir, "none.lock"), MEMEX_CLI_KEY: KEY }, [INIT,
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "memex_run_status", arguments: {} } },
      { jsonrpc: "2.0", id: 3, method: "nope" }]);
    expect(res.get(2).result.isError).toBe(true);
    expect(res.get(2).result.content[0].text).toContain("Memex is not running");
    expect(res.get(3).error.code).toBe(-32601);
  }, 20000);
});
