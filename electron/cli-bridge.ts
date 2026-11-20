/**
 * Local bridge for the `memex` CLI and MCP server (plan I1, docs/specs/MCP_BRIDGE.md).
 *
 * Modelled on the PocketPal bridge (mobile-bridge.ts):
 * - Its own client secret: 32 random bytes, shown once, stored encrypted with safeStorage (DPAPI). The harness's
 *   launch secret never leaves this process; the bridge adds it when forwarding.
 * - Attach only: requests are refused with 503 unless the managed harness is ready. Nothing here starts anything.
 * - Loopback only, on its own port (PocketPal binds the LAN; this never does).
 * - An allow-list of paths: run control, queue, specs, proofs and the MCP endpoint. Everything else is 404.
 * - Every forwarded request carries `X-Memex-Bridge: cli`, so the harness also requires the `cli_bridge` feature.
 * - While listening it keeps `runtime.lock` (cli-lock.ts) in the harness data folder, and removes it on stop.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "http";
import { randomBytes, timingSafeEqual } from "crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync, renameSync } from "fs";
import { dirname, join } from "path";
import type { SafeStorage } from "electron";
import type { HarnessService } from "./harness-service";
import { getCurrentUid } from "./identity";
import { LOCK_FILE, removeLock, writeLock, type LockFs } from "./cli-lock";

export const CLI_BRIDGE_PORT = 8766;
export const CLI_SECRET_FILE = "cli-bridge.secret";
const MAX_BODY_BYTES = 256 * 1024;

export type CliBridgeStatus = {
  state: "disabled" | "waiting-for-harness" | "starting" | "ready" | "failed";
  url: string | null;
  lockPath: string | null;
  lastError: string | null;
};

/** [method, path pattern] the CLI may reach. Anchored; ids are restricted to safe characters. */
const ID = "[A-Za-z0-9._:-]+";
export const ALLOWED_ROUTES: Array<[string, RegExp]> = [
  ["GET", /^\/v1\/tasks(\?.*)?$/],
  ["POST", /^\/v1\/tasks$/],
  ["GET", new RegExp(`^/v1/tasks/${ID}(/events|/diff)?(\\?.*)?$`)],
  ["POST", new RegExp(`^/v1/tasks/${ID}/stop$`)],
  ["POST", /^\/api\/v1\/dev\/steer$/],
  ["GET", /^\/api\/v1\/specs(\?.*)?$/],
  ["GET", new RegExp(`^/api/v1/specs/(agents|teams)/${ID}$`)],
  ["POST", /^\/api\/v1\/specs\/validate$/],
  ["GET", new RegExp(`^/api/v1/work-items/runs/${ID}(/proofs)?$`)],
  ["POST", new RegExp(`^/api/v1/work-items/proofs/${ID}/judgment$`)],
  ["GET", /^\/api\/v1\/experts$/],
  ["POST", /^\/api\/v1\/experts\/consult$/],
  ["POST", /^\/api\/v1\/mcp\/rpc$/],
  ["GET", /^\/api\/v1\/mcp\/health$/],
];

export function routeAllowed(method: string, url: string): boolean {
  return ALLOWED_ROUTES.some(([m, re]) => m === method && re.test(url));
}

const nodeLockFs: LockFs = {
  writeFile: (p, d, mode) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, d, { mode }); },
  rename: (a, b) => renameSync(a, b),
  readFile: p => readFileSync(p, "utf8"),
  unlink: p => unlinkSync(p),
  exists: p => existsSync(p),
};

export class CliBridge {
  private server: Server | null = null;
  private secret = "";
  private current: CliBridgeStatus = { state: "disabled", url: null, lockPath: null, lastError: null };
  private listeners: Array<(status: CliBridgeStatus) => void> = [];

  constructor(
    private readonly harness: HarnessService,
    private readonly safeStorage: SafeStorage,
    private readonly dataDir: string,
    private readonly version: string,
    private readonly port = CLI_BRIDGE_PORT,
    private readonly lockFs: LockFs = nodeLockFs,
  ) {
    this.loadSecret();
  }

  get lockPath(): string { return join(this.dataDir, LOCK_FILE); }
  private get secretPath(): string { return join(this.dataDir, CLI_SECRET_FILE); }

  status(): CliBridgeStatus { return { ...this.current }; }

  onStatus(listener: (status: CliBridgeStatus) => void): void {
    this.listeners.push(listener);
    listener(this.status());
  }

  /** Creates a new client secret (replacing any old one), starts the bridge, and returns the secret once. */
  async enable(): Promise<{ status: CliBridgeStatus; clientSecret?: string }> {
    await this.stop(false);
    const secret = randomBytes(32).toString("base64url");
    if (!this.saveSecret(secret)) {
      this.set({ state: "failed", url: null, lockPath: null, lastError: "Windows secure storage is unavailable; the CLI secret was not saved." });
      return { status: this.status() };
    }
    this.secret = secret;
    await this.start();
    return { status: this.status(), clientSecret: secret };
  }

  async start(): Promise<CliBridgeStatus> {
    if (!this.secret) { this.set({ state: "disabled", url: null, lockPath: null, lastError: null }); return this.status(); }
    if (this.harness.status().state !== "ready") {
      this.set({ state: "waiting-for-harness", url: null, lockPath: null, lastError: "Managed Memex harness is not running." });
      return this.status();
    }
    if (this.server) return this.status();
    this.set({ state: "starting", url: null, lockPath: null, lastError: null });
    const server = createServer((req, res) => { void this.handle(req, res); });
    this.server = server;
    return await new Promise(resolve => {
      server.once("error", error => {
        if (this.server === server) this.server = null;
        this.set({ state: "failed", url: null, lockPath: null, lastError: error.message });
        resolve(this.status());
      });
      server.listen(this.port, "127.0.0.1", () => {
        const bound = server.address();
        const actualPort = bound && typeof bound === "object" ? bound.port : this.port;
        const lockPath = this.writeLockFor(actualPort);
        this.set({ state: "ready", url: `http://127.0.0.1:${actualPort}`, lockPath, lastError: lockPath ? null : "The runtime lock file could not be written." });
        resolve(this.status());
      });
    });
  }

  async stop(clearSecret = false): Promise<void> {
    const server = this.server;
    this.server = null;
    removeLock(this.lockFs, this.lockPath, process.pid);
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    if (clearSecret) {
      this.secret = "";
      try { if (existsSync(this.secretPath)) unlinkSync(this.secretPath); } catch { /* best effort */ }
    }
    this.set({ state: "disabled", url: null, lockPath: null, lastError: null });
  }

  /** Follow the harness: listen (and keep the lock) only while it is ready. */
  async syncWithHarness(): Promise<void> {
    if (this.secret && this.harness.status().state === "ready") { await this.start(); return; }
    if (this.server) await this.stop(false);
    if (this.secret) this.set({ state: "waiting-for-harness", url: null, lockPath: null, lastError: "Managed Memex harness is not running." });
  }

  private writeLockFor(bridgePort: number): string | null {
    const h = this.harness.status() as { pid?: number | null; baseUrl?: string | null };
    const harnessPort = (() => { try { return Number(new URL(h.baseUrl ?? "").port) || 0; } catch { return 0; } })();
    try {
      writeLock(this.lockFs, this.lockPath, {
        pid: h.pid ?? process.pid, port: harnessPort, app_pid: process.pid, version: this.version,
        bridge_port: bridgePort, secret_ref: CLI_SECRET_FILE, started_at: new Date().toISOString(),
      });
      return this.lockPath;
    } catch { return null; }
  }

  private loadSecret(): void {
    try {
      if (!existsSync(this.secretPath) || !this.safeStorage.isEncryptionAvailable()) return;
      this.secret = this.safeStorage.decryptString(readFileSync(this.secretPath));
    } catch { this.secret = ""; }
  }

  private saveSecret(secret: string): boolean {
    try {
      if (!this.safeStorage.isEncryptionAvailable()) return false;
      mkdirSync(dirname(this.secretPath), { recursive: true });
      writeFileSync(this.secretPath, this.safeStorage.encryptString(secret), { mode: 0o600 });
      return true;
    } catch { return false; }
  }

  private authorised(req: IncomingMessage): boolean {
    const auth = req.headers.authorization ?? "";
    const supplied = auth.startsWith("Bearer ") ? Buffer.from(auth.slice(7)) : Buffer.alloc(0);
    const expected = Buffer.from(this.secret);
    return expected.length > 0 && supplied.length === expected.length && timingSafeEqual(supplied, expected);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Memex-Bridge", "cli");
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
    };
    // A browser page must never drive the CLI bridge: refuse anything that carries an Origin.
    if (req.headers.origin) return json(403, { error: "origin_not_allowed" });
    if (!this.authorised(req)) return json(401, { error: "unauthorized" });
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    if (method === "GET" && url === "/v1/bridge/status") {
      return json(200, { ok: true, harness: this.harness.status().state, version: this.version });
    }
    if (!routeAllowed(method, url)) return json(404, { error: "not_found" });
    const connection = this.harness.status() as { state: string; baseUrl?: string | null };
    if (connection.state !== "ready" || !connection.baseUrl) return json(503, { error: "memex_harness_unavailable" });
    const target = `${connection.baseUrl.replace(/\/$/, "")}${url}`;
    const auth = this.harness.headersFor(target);
    if (!auth) return json(503, { error: "managed_harness_auth_unavailable" });
    try {
      const body = method === "GET" ? undefined : await this.readBody(req);
      const upstream = await fetch(target, {
        method,
        headers: { ...auth, "X-authentik-uid": getCurrentUid(), "X-Memex-Bridge": "cli",
                   ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body,
        signal: AbortSignal.timeout(10 * 60_000),
      });
      res.writeHead(upstream.status, { "Content-Type": upstream.headers.get("content-type") ?? "application/json" });
      if (!upstream.body) { res.end(); return; }
      const reader = upstream.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      const tooLarge = (error as Error)?.message === "request too large";
      json(tooLarge ? 413 : 502, { error: tooLarge ? "request_too_large" : "memex_unreachable" });
    }
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += b.length;
      if (size > MAX_BODY_BYTES) throw new Error("request too large");
      chunks.push(b);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  private set(status: CliBridgeStatus): void {
    this.current = status;
    for (const listener of this.listeners) listener(this.status());
  }
}
