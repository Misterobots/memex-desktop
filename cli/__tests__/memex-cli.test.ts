/** Plan I2: the memex CLI against a mock bridge. No real Memex is ever started. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module without types
import { run } from "../main.mjs";
// @ts-expect-error plain ESM module without types
import { EXIT_NOT_RUNNING, loadKey, saveKey } from "../lib.mjs";

const KEY = "k".repeat(43);
let server: Server | undefined;
let dir = "";
let seen: Array<{ method: string; url: string; body: string; auth: string }> = [];

type Handler = (req: IncomingMessage, body: string) => { status?: number; json: unknown };

async function mockBridge(handler: Handler): Promise<Record<string, string>> {
  server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    for await (const c of req) body += c;
    seen.push({ method: req.method!, url: req.url!, body, auth: String(req.headers.authorization) });
    if (req.headers.authorization !== `Bearer ${KEY}`) { res.writeHead(401).end("{}"); return; }
    const out = handler(req, body);
    res.writeHead(out.status ?? 200, { "Content-Type": "application/json" }).end(JSON.stringify(out.json));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  const lock = join(dir, "runtime.lock");
  writeFileSync(lock, JSON.stringify({ format: "memex-runtime-lock/1", pid: process.pid, app_pid: process.pid, port: 1,
    version: "9.9.9", bridge_port: port, secret_ref: "cli-bridge.secret", started_at: "t" }));
  return { MEMEX_LOCK: lock, MEMEX_CLI_KEY: KEY, MEMEX_CLI_HOME: dir };
}

const RUNS = { runs: [
  { coordination_id: "coord-a", status: "running", title: "Add auth", started_at: 1700000000, session_id: "s-a" },
  { coordination_id: "coord-b", status: "completed", title: "Fix CSS", started_at: 1700000100, ended_at: 1700000200 },
  { coordination_id: "coord-c", status: "queued", title: "Docs", started_at: 1700000300 },
] };

function routes(req: IncomingMessage, body: string) {
  const url = req.url!;
  if (url === "/v1/bridge/status") return { json: { ok: true, harness: "ready", version: "9.9.9" } };
  if (url === "/v1/tasks" && req.method === "GET") return { json: RUNS };
  if (url === "/v1/tasks" && req.method === "POST") {
    const team = JSON.parse(body).team;
    if (team && team !== "core:code") return { status: 400, json: { detail: `team '${team}' can't be started as a direct task yet` } };
    return { status: 202, json: { coordination_id: "coord-new" } };
  }
  if (url === "/v1/tasks/coord-a") return { json: { run: RUNS.runs[0], workers: [{ worker_id: "w1", role: "coder", state: "running" }] } };
  if (url === "/v1/tasks/coord-a/stop") return { json: { run: { ...RUNS.runs[0], status: "cancelled" } } };
  if (url === "/api/v1/dev/steer") return { json: { queued: true } };
  if (url === "/api/v1/specs") return { json: { agents: [{ ref: "core:coder", name: "Coder", kind: "worker", issues: [] }], teams: [{ ref: "core:code", name: "Code", issues: ["x"] }], load_errors: [] } };
  if (url === "/api/v1/specs/validate") {
    const text = JSON.parse(body).text as string;
    return { json: text.includes("teleport") ? { kind: "agents", issues: ["tools.allow names unknown tools ['teleport']"] } : { kind: "agents", issues: [] } };
  }
  if (url === "/api/v1/work-items/runs/coord-a/proofs") return { json: { proofs: [{ proof_id: "p1", created_by: "verifier", verdict: "pass", acceptance: "candidate" }] } };
  if (url === "/api/v1/work-items/proofs/p1/judgment") return { json: { run_status: JSON.parse(body).verdict === "accept" ? "completed" : "failed" } };
  return { status: 404, json: { error: "not_found" } };
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "memex-cli-")); seen = []; });
afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("memex CLI", () => {
  it("exits 2 when Memex is not running: no lock, a stale lock, or a bridge that isn't listening", async () => {
    const env = { MEMEX_LOCK: join(dir, "runtime.lock"), MEMEX_CLI_KEY: KEY };
    await expect(run(["status"], { env })).rejects.toMatchObject({ code: EXIT_NOT_RUNNING });
    writeFileSync(env.MEMEX_LOCK, JSON.stringify({ format: "memex-runtime-lock/1", pid: 999999, app_pid: process.pid, bridge_port: 9 }));
    await expect(run(["runs", "ls"], { env, isAlive: (p: number) => p === process.pid })).rejects.toMatchObject({ code: EXIT_NOT_RUNNING, message: expect.stringContaining("stale") });
    writeFileSync(env.MEMEX_LOCK, JSON.stringify({ format: "memex-runtime-lock/1", pid: process.pid, app_pid: process.pid, bridge_port: 1 }));
    await expect(run(["runs", "ls"], { env })).rejects.toMatchObject({ code: EXIT_NOT_RUNNING });
  });

  it("status, runs, queue", async () => {
    const env = await mockBridge(routes);
    expect((await run(["status"], { env })).data).toMatchObject({ running: true, version: "9.9.9", harness: "ready" });
    const ls = await run(["runs", "ls"], { env });
    expect(ls.data.runs.map((r: { id: string }) => r.id)).toEqual(["coord-a", "coord-b", "coord-c"]);
    expect(ls.text).toContain("ID") && expect(ls.text).toContain("Add auth");
    expect((await run(["queue", "ls"], { env })).data.runs.map((r: { id: string }) => r.id)).toEqual(["coord-a", "coord-c"]);
    const show = await run(["runs", "show", "coord-a"], { env });
    expect(show.data).toEqual({ run: { id: "coord-a", status: "running", title: "Add auth", started: "2023-11-14 22:13", ended: "", error: null },
      workers: [{ id: "w1", role: "coder", state: "running" }] });
    expect(seen.every((s) => s.auth === `Bearer ${KEY}`)).toBe(true);
  });

  it("run, steer and abort", async () => {
    const env = await mockBridge(routes);
    expect((await run(["run", "Add", "a", "login page"], { env })).data).toEqual({ id: "coord-new", status: "accepted", team: "core:code" });
    expect(JSON.parse(seen.at(-1)!.body)).toEqual({ prompt: "Add a login page" });
    await expect(run(["run", "--team", "gauntlet:gauntlet", "x"], { env })).rejects.toMatchObject({ code: 1, message: expect.stringContaining("direct task") });
    expect((await run(["runs", "steer", "coord-a", "use the existing session table"], { env })).data).toEqual({ id: "coord-a", steered: true });
    expect(JSON.parse(seen.at(-1)!.body)).toEqual({ session_id: "s-a", message: "use the existing session table" });
    expect((await run(["runs", "abort", "coord-a"], { env })).data).toEqual({ id: "coord-a", status: "cancelled" });
  });

  it("specs and proofs", async () => {
    const env = await mockBridge(routes);
    expect((await run(["specs", "ls"], { env })).data.specs).toEqual([
      { ref: "core:coder", type: "worker", name: "Coder", ok: "ok" }, { ref: "core:code", type: "team", name: "Code", ok: "problems" }]);
    const good = join(dir, "good.yaml");
    writeFileSync(good, "spec: agent/1\nid: x\n");
    expect(await run(["specs", "validate", good], { env })).toMatchObject({ code: 0, data: { valid: true, kind: "agents" } });
    const bad = join(dir, "bad.yaml");
    writeFileSync(bad, "spec: agent/1\ntools: {allow: [teleport]}\n");
    const r = await run(["specs", "validate", bad], { env });
    expect(r.code).toBe(1);
    expect(r.text).toContain("teleport");
    expect((await run(["proof", "ls", "coord-a"], { env })).data.proofs).toEqual([{ id: "p1", by: "verifier", verdict: "pass", acceptance: "candidate" }]);
    expect((await run(["proof", "judge", "p1", "accept", "--note", "looks right"], { env })).data).toEqual({ proof: "p1", verdict: "accept", run_status: "completed" });
    expect(JSON.parse(seen.at(-1)!.body)).toEqual({ verdict: "accept", evidence: "looks right" });
    await expect(run(["proof", "judge", "p1", "maybe"], { env })).rejects.toMatchObject({ code: 1 });
  });

  it("a refused key and a 503 are reported plainly", async () => {
    const env = await mockBridge(routes);
    await expect(run(["runs", "ls"], { env: { ...env, MEMEX_CLI_KEY: "wrong" } })).rejects.toMatchObject({ message: expect.stringContaining("refused the CLI key") });
    server!.removeAllListeners("request");
    server!.on("request", (_q, s) => s.writeHead(503).end(JSON.stringify({ error: "memex_harness_unavailable" })));
    await expect(run(["runs", "ls"], { env })).rejects.toMatchObject({ code: EXIT_NOT_RUNNING });
  });

  it("--json output keeps a stable shape", async () => {
    const env = await mockBridge(routes);
    const shapes = {
      status: Object.keys((await run(["status"], { env })).data).sort(),
      runsLs: Object.keys((await run(["runs", "ls"], { env })).data.runs[0]).sort(),
      run: Object.keys((await run(["run", "x"], { env })).data).sort(),
      proof: Object.keys((await run(["proof", "ls", "coord-a"], { env })).data.proofs[0]).sort(),
    };
    expect(shapes).toMatchInlineSnapshot(`
      {
        "proof": [
          "acceptance",
          "by",
          "id",
          "verdict",
        ],
        "run": [
          "id",
          "status",
          "team",
        ],
        "runsLs": [
          "ended",
          "error",
          "id",
          "started",
          "status",
          "title",
        ],
        "status": [
          "bridge",
          "harness",
          "lock",
          "running",
          "version",
        ],
      }
    `);
  });

  it("auth login saves the key for later calls and validates it", async () => {
    const env = { MEMEX_CLI_HOME: dir, MEMEX_CLI_KEY_STORE: "plain" };
    await expect(run(["auth", "login", "short"], { env })).rejects.toMatchObject({ code: 1 });
    expect((await run(["auth", "login"], { env, stdin: `${KEY}\n` })).data.saved).toBe(true);
    expect(loadKey(env)).toBe(KEY);
    expect((await run(["auth", "logout"], { env })).data.removed).toBe(true);
    expect(loadKey(env)).toBe("");
    saveKey(KEY, env);
    expect(loadKey(env)).toBe(KEY);
  });
});
