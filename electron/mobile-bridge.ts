/**
 * Narrow PocketPal bridge for the current app-managed Memex harness.
 * The bridge has its own pairing secret, keeps that secret encrypted at rest,
 * and never forwards the harness's launch secret to the phone.
 */
import { createServer, type Server } from "http";
import { randomBytes, timingSafeEqual } from "crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from "fs";
import { dirname } from "path";
import { networkInterfaces } from "os";
import type { SafeStorage } from "electron";
import type { HarnessService } from "./harness-service";
import { getCurrentUid } from "./identity";

const MOBILE_BRIDGE_PORT = 8765;
const MAX_BODY_BYTES = 16 * 1024;

export type MobileBridgeStatus = {
  state: "disabled" | "waiting-for-harness" | "starting" | "ready" | "failed";
  url: string | null;
  lastError: string | null;
};

type MobileSignal =
  | { kind: "approval"; callId: string; toolName: string; arguments: unknown }
  | { kind: "complete"; response: string; error?: string };

async function* parseSse(reader: ReadableStreamDefaultReader<Uint8Array>): AsyncGenerator<any> {
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let boundary: number;
    while ((boundary = buffer.search(/\r?\n\r?\n/)) >= 0) {
      const frame = buffer.slice(0, boundary);
      const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] ?? "\n\n";
      buffer = buffer.slice(boundary + separator.length);
      const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") continue;
      try { yield JSON.parse(data); } catch { /* ignore malformed keepalive frames */ }
    }
    if (done) break;
  }
}

class MobileRequestRun {
  private events: AsyncGenerator<any>;
  private answer = "";
  private failure = "";

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) { this.events = parseSse(reader); }

  async next(): Promise<MobileSignal> {
    while (true) {
      const next = await this.events.next();
      if (next.done) return { kind: "complete", response: this.answer, ...(this.failure ? { error: this.failure } : {}) };
      const delta = next.value?.choices?.[0]?.delta;
      if (delta?.type === "content" && typeof delta.content === "string") this.answer += delta.content;
      if (delta?.type === "error" && typeof delta.content === "string") this.failure = delta.content;
      if (delta?.type === "tool_approval_needed" && typeof delta.tool_call_id === "string") {
        return {
          kind: "approval",
          callId: delta.tool_call_id,
          toolName: typeof delta.tool_name === "string" ? delta.tool_name : "MCP tool",
          arguments: delta.tool_input ?? {},
        };
      }
    }
  }

  async cancel(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
    await this.events.return?.(undefined);
  }
}

function lanAddress(): string | null {
  const candidates = Object.values(networkInterfaces()).flatMap(items => items ?? [])
    .filter(item => item.family === "IPv4" && !item.internal)
    .map(item => item.address);
  // Prefer the verified workstation subnet, then RFC1918 IPv4 addresses.
  return candidates.find(value => value.startsWith("192.168.2."))
    ?? candidates.find(value => /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(value))
    ?? null;
}

export class MobileBridge {
  private server: Server | null = null;
  private pairingSecret = "";
  private pendingApprovals = new Map<string, { run: MobileRequestRun; toolName: string; arguments: unknown }>();
  private activeRuns = new Set<MobileRequestRun>();
  private activeControllers = new Set<AbortController>();
  private current: MobileBridgeStatus = { state: "disabled", url: null, lastError: null };
  private listeners: Array<(status: MobileBridgeStatus) => void> = [];

  constructor(
    private readonly harness: HarnessService,
    private readonly safeStorage: SafeStorage,
    private readonly secretPath: string,
    private readonly port = MOBILE_BRIDGE_PORT,
    private readonly bindAddress?: string,
  ) {
    this.loadSecret();
  }

  status(): MobileBridgeStatus { return { ...this.current }; }

  onStatus(listener: (status: MobileBridgeStatus) => void): void {
    this.listeners.push(listener);
    listener(this.status());
  }

  /** Creates a new client secret, enables the bridge, and returns the secret once. */
  async enableAndPair(): Promise<{ status: MobileBridgeStatus; pairingSecret?: string }> {
    if (this.harness.status().state !== "ready") {
      this.set({ state: "waiting-for-harness", url: null, lastError: "Enable the managed Memex harness first." });
      return { status: this.status() };
    }
    await this.stop(false);
    const secret = randomBytes(32).toString("base64url");
    if (!this.saveSecret(secret)) {
      this.set({ state: "failed", url: null, lastError: "Windows secure storage is unavailable; the pairing secret was not saved." });
      return { status: this.status() };
    }
    this.pairingSecret = secret;
    await this.start();
    return { status: this.status(), ...(this.current.state === "ready" ? { pairingSecret: secret } : {}) };
  }

  async start(): Promise<MobileBridgeStatus> {
    if (!this.pairingSecret) {
      this.set({ state: "disabled", url: null, lastError: null });
      return this.status();
    }
    if (this.harness.status().state !== "ready") {
      this.set({ state: "waiting-for-harness", url: null, lastError: "Managed Memex harness is not running." });
      return this.status();
    }
    if (this.server) return this.status();
    const address = this.bindAddress ?? lanAddress();
    if (!address) {
      this.set({ state: "failed", url: null, lastError: "No private IPv4 network interface is available." });
      return this.status();
    }
    this.set({ state: "starting", url: null, lastError: null });
    const server = createServer((request, response) => { void this.handle(request, response); });
    this.server = server;
    return await new Promise(resolve => {
      server.once("error", error => {
        if (this.server === server) this.server = null;
        this.set({ state: "failed", url: null, lastError: error.message });
        resolve(this.status());
      });
      server.listen(this.port, address, () => {
        const bound = server.address();
        const actualPort = bound && typeof bound === "object" ? bound.port : this.port;
        this.set({ state: "ready", url: `http://${address}:${actualPort}/v1`, lastError: null });
        resolve(this.status());
      });
    });
  }

  async stop(clearPairing = false): Promise<void> {
    const server = this.server;
    this.server = null;
    await Promise.all([...this.activeRuns].map(run => run.cancel()));
    this.activeRuns.clear();
    this.pendingApprovals.clear();
    for (const controller of this.activeControllers) controller.abort();
    this.activeControllers.clear();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    if (clearPairing) {
      this.pairingSecret = "";
      try { if (existsSync(this.secretPath)) unlinkSync(this.secretPath); } catch { /* best-effort secret removal */ }
    }
    this.set({ state: "disabled", url: null, lastError: null });
  }

  /** Stop the listener when the managed harness is stopping or failed. */
  async syncWithHarness(): Promise<void> {
    if (this.pairingSecret && this.harness.status().state === "ready") await this.start();
    else if (this.server) {
      await this.stop(false);
      if (this.pairingSecret) this.set({ state: "waiting-for-harness", url: null, lastError: "Managed Memex harness is not running." });
    }
    else if (this.pairingSecret) this.set({ state: "waiting-for-harness", url: null, lastError: "Managed Memex harness is not running." });
  }

  private loadSecret(): void {
    try {
      if (!existsSync(this.secretPath) || !this.safeStorage.isEncryptionAvailable()) return;
      this.pairingSecret = this.safeStorage.decryptString(readFileSync(this.secretPath));
    } catch {
      this.pairingSecret = "";
    }
  }

  private saveSecret(secret: string): boolean {
    try {
      if (!this.safeStorage.isEncryptionAvailable()) return false;
      mkdirSync(dirname(this.secretPath), { recursive: true });
      writeFileSync(this.secretPath, this.safeStorage.encryptString(secret), { mode: 0o600 });
      return true;
    } catch { return false; }
  }

  private async handle(request: import("http").IncomingMessage, response: import("http").ServerResponse): Promise<void> {
    let requestController: AbortController | null = null;
    let requestTimeout: ReturnType<typeof setTimeout> | undefined;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    const auth = request.headers.authorization ?? "";
    const supplied = auth.startsWith("Bearer ") ? Buffer.from(auth.slice(7)) : Buffer.alloc(0);
    const expected = Buffer.from(this.pairingSecret);
    if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      response.writeHead(401).end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (request.method !== "POST" || !["/v1/ask", "/v1/approval"].includes(request.url ?? "")) {
      response.writeHead(404).end(JSON.stringify({ error: "not_found" }));
      return;
    }
    if (this.harness.status().state !== "ready") {
      response.writeHead(503).end(JSON.stringify({ error: "memex_harness_unavailable" }));
      return;
    }
    try {
      const raw = await this.readBody(request);
      const body = JSON.parse(raw) as { request?: unknown; callId?: unknown; approved?: unknown };
      if (request.url === "/v1/approval") {
        await this.handleApproval(body, response);
        return;
      }
      const prompt = typeof body.request === "string" ? body.request.trim() : "";
      if (!prompt || prompt.length > 8_000) {
        response.writeHead(400).end(JSON.stringify({ error: "request_must_be_1_to_8000_characters" }));
        return;
      }
      const target = this.harnessTarget("/v1/chat/completions");
      if (!target) {
        response.writeHead(503).end(JSON.stringify({ error: "managed_harness_auth_unavailable" }));
        return;
      }
      requestController = new AbortController();
      requestTimeout = setTimeout(() => requestController?.abort(), 5 * 60_000);
      this.activeControllers.add(requestController);
      const upstream = await fetch(target.url, {
        method: "POST",
        headers: { ...target.headers, "X-authentik-uid": getCurrentUid(), "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "default",
          messages: [{ role: "user", content: prompt }],
          stream: true,
          mobile_mode: true,
          session_id: "pocketpal-mobile",
          dev_permission_mode: "default",
        }),
        signal: requestController.signal,
      });
      if (!upstream.ok || !upstream.body) {
        const detail = (await upstream.text()).slice(0, 1500);
        response.writeHead(upstream.status || 502).end(JSON.stringify({ error: "memex_request_failed", detail: detail || upstream.statusText }));
        return;
      }
      const run = new MobileRequestRun(upstream.body.getReader());
      this.activeRuns.add(run);
      await this.returnNextSignal(run, response);
    } catch (error: any) {
      const status = error?.message === "request too large" ? 413 : error instanceof SyntaxError ? 400 : 502;
      response.writeHead(status).end(JSON.stringify({ error: status === 413 ? "request_too_large" : status === 400 ? "invalid_json" : "memex_unreachable" }));
    } finally {
      if (requestController) this.activeControllers.delete(requestController);
      if (requestTimeout) clearTimeout(requestTimeout);
    }
  }

  private async handleApproval(body: { callId?: unknown; approved?: unknown }, response: import("http").ServerResponse): Promise<void> {
    const callId = typeof body.callId === "string" ? body.callId : "";
    if (!callId || typeof body.approved !== "boolean") {
      response.writeHead(400).end(JSON.stringify({ error: "approval_requires_call_id_and_boolean_decision" }));
      return;
    }
    const pending = this.pendingApprovals.get(callId);
    if (!pending) {
      response.writeHead(404).end(JSON.stringify({ error: "approval_not_found_or_expired" }));
      return;
    }
    const target = this.harnessTarget(`/api/v1/dev/${body.approved ? "approve" : "deny"}/${encodeURIComponent(callId)}`);
    if (!target) {
      response.writeHead(503).end(JSON.stringify({ error: "managed_harness_auth_unavailable" }));
      return;
    }
    const upstream = await fetch(target.url, {
      method: "POST",
      headers: { ...target.headers, "X-authentik-uid": getCurrentUid(), "Content-Type": "application/json" },
      body: body.approved ? JSON.stringify({ auto: "none", tool_name: pending.toolName }) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const approvalResult = await upstream.json().catch(() => ({})) as any;
    if (!upstream.ok) {
      response.writeHead(upstream.status).end(JSON.stringify({ error: approvalResult?.detail ?? "approval_decision_failed" }));
      return;
    }
    this.pendingApprovals.delete(callId);
    await this.returnNextSignal(pending.run, response);
  }

  private async returnNextSignal(run: MobileRequestRun, response: import("http").ServerResponse): Promise<void> {
    const signal = await run.next();
    if (signal.kind === "approval") {
      this.pendingApprovals.set(signal.callId, { run, toolName: signal.toolName, arguments: signal.arguments });
      response.writeHead(200).end(JSON.stringify({
        approvalRequired: { callId: signal.callId, toolName: signal.toolName, arguments: signal.arguments },
      }));
      return;
    }
    this.activeRuns.delete(run);
    for (const [callId, pending] of this.pendingApprovals) if (pending.run === run) this.pendingApprovals.delete(callId);
    if (signal.error && !signal.response) {
      response.writeHead(502).end(JSON.stringify({ error: signal.error }));
      return;
    }
    response.writeHead(200).end(JSON.stringify({ response: signal.response || signal.error || "Memex returned no answer text." }));
  }

  private harnessTarget(path: string): { url: string; headers: Record<string, string> } | null {
    const connection = this.harness.status();
    if (connection.state !== "ready" || !connection.baseUrl) return null;
    const url = `${connection.baseUrl.replace(/\/$/, "")}${path}`;
    const headers = this.harness.headersFor(url);
    return headers ? { url, headers } : null;
  }

  private async readBody(request: import("http").IncomingMessage): Promise<string> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_BODY_BYTES) throw new Error("request too large");
      chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  private set(status: MobileBridgeStatus): void {
    this.current = status;
    for (const listener of this.listeners) listener(this.status());
  }
}
