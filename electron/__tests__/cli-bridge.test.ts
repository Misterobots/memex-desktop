import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SafeStorage } from "electron";
import type { HarnessService } from "../harness-service";

vi.mock("../identity", () => ({ getCurrentUid: () => "cli-bridge-test-user" }));

import { CliBridge, routeAllowed } from "../cli-bridge";
import { isStale, LOCK_FORMAT, readLock, removeLock, writeLock, type LockFs } from "../cli-lock";

let bridge: CliBridge | undefined;
let harnessServer: Server | undefined;
let dir = "";
let harnessState = "ready";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve()); });
  const a = server.address();
  if (!a || typeof a === "string") throw new Error("no port");
  return `http://127.0.0.1:${a.port}`;
}

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (v: string) => Buffer.from(`encrypted:${v}`),
  decryptString: (v: Buffer) => v.toString().slice("encrypted:".length),
} as SafeStorage;

async function makeBridge(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  harnessServer = createServer(handler);
  const harnessUrl = await listen(harnessServer);
  dir = await mkdtemp(join(tmpdir(), "memex-cli-bridge-"));
  harnessState = "ready";
  const harness = {
    status: () => ({ state: harnessState, baseUrl: harnessUrl, pid: process.pid }),
    headersFor: (url: string) => url.startsWith(harnessUrl) ? { Authorization: "Bearer LAUNCH-SECRET" } : null,
  } as unknown as HarnessService;
  bridge = new CliBridge(harness, safeStorage, dir, "9.9.9", 0);
  const on = await bridge.enable();
  if (!on.status.url || !on.clientSecret) throw new Error(on.status.lastError || "bridge not ready");
  return { url: on.status.url, secret: on.clientSecret, harnessPort: Number(new URL(harnessUrl).port) };
}

afterEach(async () => {
  await bridge?.stop(true);
  bridge = undefined;
  if (harnessServer?.listening) await new Promise<void>(r => harnessServer!.close(() => r()));
  harnessServer = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = "";
});

describe("CLI bridge lock file", () => {
  it("is written while the bridge listens, holds no secret, and is removed on stop", async () => {
    const { url, secret, harnessPort } = await makeBridge((_q, s) => s.end());
    const path = join(dir, "runtime.lock");
    const lock = JSON.parse(readFileSync(path, "utf8"));
    expect(lock).toMatchObject({ format: LOCK_FORMAT, pid: process.pid, app_pid: process.pid, port: harnessPort,
      version: "9.9.9", bridge_port: Number(new URL(url).port), secret_ref: "cli-bridge.secret" });
    expect(readFileSync(path, "utf8")).not.toContain(secret);
    expect(readFileSync(join(dir, "cli-bridge.secret"), "utf8")).toBe(`encrypted:${secret}`);
    await bridge!.stop(false);
    expect(existsSync(path)).toBe(false);
  });

  it("goes away when the harness stops, and comes back with it", async () => {
    await makeBridge((_q, s) => s.end());
    const path = join(dir, "runtime.lock");
    harnessState = "stopped";
    await bridge!.syncWithHarness();
    expect(existsSync(path)).toBe(false);
    expect(bridge!.status().state).toBe("waiting-for-harness");
    harnessState = "ready";
    await bridge!.syncWithHarness();
    expect(existsSync(path)).toBe(true);
  });

  it("detects a stale lock and never removes another app's lock", () => {
    const files = new Map<string, string>();
    const fs: LockFs = {
      writeFile: (p, d) => { files.set(p, d); }, rename: (a, b) => { files.set(b, files.get(a)!); files.delete(a); },
      readFile: p => files.get(p)!, unlink: p => { files.delete(p); }, exists: p => files.has(p),
    };
    const lock = writeLock(fs, "/d/runtime.lock", { pid: 111, port: 8770, app_pid: 222, version: "1", bridge_port: 8766, secret_ref: "s", started_at: "t" });
    expect(readLock(fs, "/d/runtime.lock")).toEqual(lock);
    expect(isStale(lock, pid => pid === 111 || pid === 222)).toBe(false);
    expect(isStale(lock, pid => pid === 222)).toBe(true);   // harness gone
    expect(isStale(lock, pid => pid === 111)).toBe(true);   // app gone
    expect(removeLock(fs, "/d/runtime.lock", 999)).toBe(false);
    expect(files.has("/d/runtime.lock")).toBe(true);
    expect(removeLock(fs, "/d/runtime.lock", 222)).toBe(true);
    files.set("/d/runtime.lock", "{not json");
    expect(readLock(fs, "/d/runtime.lock")).toBeNull();
  });
});

describe("CLI bridge HTTP", () => {
  it("requires its own key, forwards allow-listed calls with the launch secret added, and marks them", async () => {
    let seen: IncomingMessage | undefined;
    let body = "";
    const { url, secret } = await makeBridge(async (req, res) => {
      seen = req;
      for await (const c of req) body += c;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, path: req.url }));
    });
    expect((await fetch(`${url}/v1/tasks`)).status).toBe(401);
    expect((await fetch(`${url}/v1/tasks`, { headers: { Authorization: "Bearer LAUNCH-SECRET" } })).status).toBe(401);
    const r = await fetch(`${url}/v1/tasks/coord-1/stop`, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, body: "{}" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, path: "/v1/tasks/coord-1/stop" });
    expect(seen!.headers.authorization).toBe("Bearer LAUNCH-SECRET");
    expect(seen!.headers["x-memex-bridge"]).toBe("cli");
    expect(seen!.headers["x-authentik-uid"]).toBe("cli-bridge-test-user");
    expect(body).toBe("{}");
    expect(r.headers.get("authorization")).toBeNull();
  });

  it("refuses paths outside the allow-list, browser origins, and a harness that isn't ready", async () => {
    const { url, secret } = await makeBridge((_q, s) => s.end("{}"));
    const auth = { Authorization: `Bearer ${secret}` };
    expect((await fetch(`${url}/v1/chat/completions`, { method: "POST", headers: auth, body: "{}" })).status).toBe(404);
    expect((await fetch(`${url}/v1/tasks/coord-1/approve`, { method: "POST", headers: auth })).status).toBe(404);
    expect((await fetch(`${url}/v1/tasks`, { headers: { ...auth, Origin: "https://evil.example" } })).status).toBe(403);
    expect(await (await fetch(`${url}/v1/bridge/status`, { headers: auth })).json()).toMatchObject({ ok: true, harness: "ready" });
    harnessState = "starting";
    expect((await fetch(`${url}/v1/tasks`, { headers: auth })).status).toBe(503);
  });

  it("rotating the key revokes the old one", async () => {
    const { url, secret } = await makeBridge((_q, s) => s.end("{}"));
    const again = await bridge!.enable();
    const newUrl = again.status.url!;
    expect((await fetch(`${newUrl}/v1/tasks`, { headers: { Authorization: `Bearer ${secret}` } })).status).toBe(401);
    expect((await fetch(`${newUrl}/v1/tasks`, { headers: { Authorization: `Bearer ${again.clientSecret}` } })).status).toBe(200);
    expect(url).toBeTruthy();
  });

  it("the allow-list is anchored", () => {
    expect(routeAllowed("GET", "/v1/tasks?limit=5")).toBe(true);
    expect(routeAllowed("GET", "/v1/tasks/coord-1/events")).toBe(true);
    expect(routeAllowed("POST", "/api/v1/work-items/proofs/p1/judgment")).toBe(true);
    for (const [m, u] of [["GET", "/v1/tasks/../conversations"], ["GET", "/v1/tasks/x/push/preview"], ["POST", "/api/v1/specs/agents/x"],
                          ["DELETE", "/api/v1/specs/agents/x"], ["GET", "/v1/tasksX"]]) {
      expect(routeAllowed(m!, u!)).toBe(false);
    }
  });
});
