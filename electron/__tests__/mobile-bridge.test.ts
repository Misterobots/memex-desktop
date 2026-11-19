import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SafeStorage } from "electron";
import type { HarnessService } from "../harness-service";

vi.mock("../identity", () => ({ getCurrentUid: () => "mobile-bridge-test-user" }));

import { MobileBridge } from "../mobile-bridge";

type ChatRequest = { model: string; messages: Array<{ role: string; content: string }>; mobile_mode: boolean; session_id: string };

let bridge: MobileBridge | undefined;
let harnessServer: Server | undefined;
let tempDirectory = "";

async function start(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server | undefined): Promise<void> {
  if (!server?.listening) return;
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function makeBridge(handler: (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => void) {
  harnessServer = createServer(handler);
  const harnessUrl = await start(harnessServer);
  tempDirectory = await mkdtemp(join(tmpdir(), "memex-pocketpal-bridge-"));
  const harness = {
    status: () => ({ state: "ready", baseUrl: harnessUrl }),
    headersFor: (url: string) => url.startsWith(harnessUrl) ? { "X-Harness-Session": "test-session" } : null,
  } as unknown as HarnessService;
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
    decryptString: (value: Buffer) => value.toString().slice("encrypted:".length),
  } as SafeStorage;
  bridge = new MobileBridge(harness, safeStorage, join(tempDirectory, "pairing-key.bin"), 0, "127.0.0.1");
  const paired = await bridge.enableAndPair();
  if (!paired.status.url || !paired.pairingSecret) throw new Error(paired.status.lastError || "Bridge did not become ready.");
  return { baseUrl: paired.status.url, secret: paired.pairingSecret };
}

afterEach(async () => {
  await bridge?.stop(true);
  bridge = undefined;
  await close(harnessServer);
  harnessServer = undefined;
  if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true });
  tempDirectory = "";
  vi.restoreAllMocks();
});

describe("PocketPal mobile bridge HTTP flow", () => {
  it("requires its pairing key and returns the managed harness answer", async () => {
    let observed: { request: ChatRequest; uid: string | undefined; session: string | undefined } | undefined;
    const paired = await makeBridge(async (request, response) => {
      if (request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      observed = {
        request: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        uid: request.headers["x-authentik-uid"] as string | undefined,
        session: request.headers["x-harness-session"] as string | undefined,
      };
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(`data: ${JSON.stringify({ choices: [{ delta: { type: "content", content: "Harness reply" } }] })}\n\ndata: [DONE]\n\n`);
    });

    const unauthorized = await fetch(`${paired.baseUrl}/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: "hello" }),
    });
    expect(unauthorized.status).toBe(401);

    const response = await fetch(`${paired.baseUrl}/ask`, {
      method: "POST",
      headers: { Authorization: `Bearer ${paired.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Summarize my Memex notes" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ response: "Harness reply" });
    expect(observed).toEqual({
      request: {
        model: "default",
        messages: [{ role: "user", content: "Summarize my Memex notes" }],
        stream: true,
        mobile_mode: true,
        session_id: "pocketpal-mobile",
        dev_permission_mode: "default",
      },
      uid: "mobile-bridge-test-user",
      session: "test-session",
    });
  });

  it("relays an MCP approval and resumes the paused harness response", async () => {
    let pausedResponse: import("node:http").ServerResponse | undefined;
    let approvedBody: Record<string, unknown> | undefined;
    const paired = await makeBridge(async (request, response) => {
      if (request.url === "/v1/chat/completions") {
        pausedResponse = response;
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { type: "tool_approval_needed", tool_call_id: "call-17", tool_name: "mcp_home_assistant_control", tool_input: { entity_id: "light.study", action: "turn_on" } } }] })}\n\n`);
        return;
      }
      if (request.url === "/api/v1/dev/approve/call-17") {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        approvedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
        pausedResponse?.end(`data: ${JSON.stringify({ choices: [{ delta: { type: "content", content: "The study light is on." } }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      response.writeHead(404).end();
    });

    const initial = await fetch(`${paired.baseUrl}/ask`, {
      method: "POST",
      headers: { Authorization: `Bearer ${paired.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Turn on the study light" }),
    });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({
      approvalRequired: {
        callId: "call-17",
        toolName: "mcp_home_assistant_control",
        arguments: { entity_id: "light.study", action: "turn_on" },
      },
    });

    const resumed = await fetch(`${paired.baseUrl}/approval`, {
      method: "POST",
      headers: { Authorization: `Bearer ${paired.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ callId: "call-17", approved: true }),
    });
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toEqual({ response: "The study light is on." });
    expect(approvedBody).toEqual({ auto: "none", tool_name: "mcp_home_assistant_control" });
  });
});
