import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeSSEDelta, runEventTypeForSSE, streamChat } from "../sse-stream";

afterEach(() => vi.unstubAllGlobals());

describe("normalizeSSEDelta", () => {
  it("preserves nested runtime control types used by rejection and verification", () => {
    expect(normalizeSSEDelta({ type: "status", content: "Rejected", data: { type: "generation_rejected" } })).toMatchObject({ type: "status", data: { type: "generation_rejected" } });
    expect(normalizeSSEDelta({ type: "status", content: "Needs another check", decision: "correct", data: { type: "process_verdict" } })).toMatchObject({ type: "status", data: { type: "process_verdict", decision: "correct" } });
  });
  it("maps DevHarness events to stable renderer types", () => {
    expect(normalizeSSEDelta({ type: "tool_start", content: "read_file" })).toMatchObject({ type: "tool_call_start", content: "read_file", data: { type: "tool_start" } });
  });
  it("maps standard streamed tool calls to the same activity type", () => {
    expect(normalizeSSEDelta({ type: "tool_call", content: "read_file src/App.tsx", tool_name: "read_file" }))
      .toMatchObject({ type: "tool_call_start", content: "read_file src/App.tsx", data: { type: "tool_call", tool_name: "read_file" } });
  });
  it("keeps unknown runtime events visible as logs", () => {
    expect(normalizeSSEDelta({ type: "new_runtime_event", content: { ok: true } })).toMatchObject({ type: "log", content: '{"ok":true}', data: { type: "new_runtime_event" } });
  });
  it("preserves terminal Pioneer lifecycle identity and state from the runtime", () => {
    expect(normalizeSSEDelta({
      type: "swarm_worker_completed",
      content: "Shannon completed",
      worker_id: "lens-1",
      role: "researcher",
      pioneer_name: "Shannon",
      state: "completed",
    })).toMatchObject({
      type: "log",
      data: {
        type: "swarm_worker_completed",
        worker_id: "lens-1",
        role: "researcher",
        pioneer_name: "Shannon",
        state: "completed",
      },
    });
  });
  it("preserves plain text deltas without rich payload data", () => {
    expect(normalizeSSEDelta({ type: "content", content: "hello" })).toMatchObject({ type: "message", content: "hello", data: undefined });
  });

  it("preserves the backend stable event envelope", () => {
    const event = normalizeSSEDelta({
      type: "tool_result",
      content: "ok",
      run_id: "run-1",
      seq: 4,
      event_ts: "2026-08-25T00:00:00Z",
      event: { type: "tool_result", run_id: "run-1", seq: 4, ts: "2026-08-25T00:00:00Z", payload: { ok: true } },
    });
    expect(event).toMatchObject({ run_id: "run-1", seq: 4, event: { payload: { ok: true } } });
  });

  it("retains the Collective run identity for a later debate continuation", () => {
    const event = normalizeSSEDelta({ type: "collective_run", content: "Collective run coord-1 is ready.", coordination_id: "coord-1" });
    expect(event).toMatchObject({ type: "log", data: { type: "collective_run", coordination_id: "coord-1" } });
  });

  it("maps runtime events to the run inspector contract", () => {
    expect(runEventTypeForSSE(normalizeSSEDelta({ type: "approval_requested", content: "write" })!)).toBe("permission");
    expect(runEventTypeForSSE(normalizeSSEDelta({ type: "file_change", content: "file.ts" })!)).toBe("file_write");
    expect(runEventTypeForSSE(normalizeSSEDelta({ type: "continuation", content: "resuming" })!)).toBe("status");
  });
});

describe("streamChat attachment contract", () => {
  it("serializes only the attachment payload, never a desktop path", () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      () => new Promise<Response>(() => undefined),
    );
    vi.stubGlobal("fetch", fetchMock);
    streamChat({
      messages: [{ role: "user", content: "Use this" }],
      mode: "chat",
      modeFlags: {},
      model: "qwen3:14b",
      attachments: [{ name: "brief.md", mimeType: "text/markdown", data: "YQ==", size: 1 }],
      onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    const request = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(request.attachments).toEqual([{ name: "brief.md", mimeType: "text/markdown", data: "YQ==", size: 1 }]);
    expect(JSON.stringify(request)).not.toContain("C:/");
  });
});

describe("streamChat terminal errors", () => {
  const streamedResponse = (payload: unknown) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
      controller.close();
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });

  it("ends as an error when the runtime emits an error event before normal EOF", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(streamedResponse({
      choices: [{ delta: { type: "error", content: "Agentic loop exceeded 12 iterations — stopping." } }],
    }))));
    const onDone = vi.fn();
    let resolveError!: (error: Error) => void;
    const errorReceived = new Promise<Error>((resolve) => { resolveError = resolve; });
    const onError = vi.fn(resolveError);

    streamChat({
      messages: [{ role: "user", content: "try" }],
      mode: "code",
      modeFlags: { dev_mode: true },
      model: "gemma4:26b",
      onEvent: vi.fn(), onDone, onError,
    });

    await expect(errorReceived).resolves.toMatchObject({
      message: "Agentic loop exceeded 12 iterations — stopping.",
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("surfaces a plain-language reading on the error while keeping the raw message", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    let resolveError!: (error: Error) => void;
    const errorReceived = new Promise<Error>((resolve) => { resolveError = resolve; });
    streamChat({
      messages: [{ role: "user", content: "try" }],
      mode: "chat",
      modeFlags: {},
      model: "gemma4:26b",
      onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn(resolveError),
    });
    const error = await errorReceived;
    expect(error.message).toBe("Failed to fetch");
    expect((error as Error & { friendly: { kind: string } }).friendly.kind).toBe("unreachable");
  });

  it("gives the missing-model refusal the same friendly shape", () => {
    const onError = vi.fn();
    streamChat({ messages: [], mode: "chat", modeFlags: {}, model: "  ", onEvent: vi.fn(), onDone: vi.fn(), onError });
    expect(onError.mock.calls[0][0].friendly).toBeTruthy();
    expect(onError.mock.calls[0][0].message).toContain("No model selected");
  });

  it("does not fail a completed run whose streamed text starts with 'Error: ${'", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(streamedResponse({
      choices: [{ delta: { content: "Error: ${" } }],
    }))));
    const onDone = vi.fn();
    const onError = vi.fn();
    streamChat({
      messages: [{ role: "user", content: "show the code" }],
      mode: "code",
      modeFlags: { dev_mode: true },
      model: "gemma4:26b",
      onEvent: vi.fn(), onDone, onError,
    });
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(onError).not.toHaveBeenCalled();
  });

  it("does not report an error raised after onDone already ran", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(streamedResponse({ choices: [{ delta: { content: "ok" } }] }))));
    const onError = vi.fn();
    const onDone = vi.fn(() => { throw new Error("late failure in done handler"); });
    streamChat({
      messages: [{ role: "user", content: "try" }],
      mode: "chat",
      modeFlags: {},
      model: "gemma4:26b",
      onEvent: vi.fn(), onDone, onError,
    });
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onError).not.toHaveBeenCalled();
  });

  it("still marks a normal empty stream as done", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(streamedResponse({ choices: [{ delta: { content: "" } }] }))));
    const onDone = vi.fn();
    const onError = vi.fn();

    streamChat({
      messages: [{ role: "user", content: "try" }],
      mode: "chat",
      modeFlags: {},
      model: "gemma4:26b",
      onEvent: vi.fn(), onDone, onError,
    });

    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(onError).not.toHaveBeenCalled();
  });

  it("preserves a long response split across transport chunks and a final unterminated SSE frame", async () => {
    const expected = "long-response-🧪-".repeat(12_000);
    const frames = Array.from({ length: 240 }, (_, index) => {
      const start = Math.floor(expected.length * index / 240);
      const end = Math.floor(expected.length * (index + 1) / 240);
      return `data: ${JSON.stringify({ choices: [{ delta: { content: expected.slice(start, end) } }] })}\n\n`;
    });
    // The final data frame intentionally has no trailing newline, which some
    // proxies omit when closing a long-running response.
    frames.push(`data: ${JSON.stringify({ choices: [{ delta: { content: "stream-tail" } }] })}`);
    const bytes = new TextEncoder().encode(frames.join(""));
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 733) controller.enqueue(bytes.slice(offset, offset + 733));
        controller.close();
      },
    }), { status: 200, headers: { "Content-Type": "text/event-stream" } }))));
    let done!: () => void;
    let fail!: (error: Error) => void;
    const finished = new Promise<void>((resolve, reject) => { done = resolve; fail = reject; });
    const received: string[] = [];

    streamChat({
      messages: [{ role: "user", content: "continue" }],
      mode: "chat",
      modeFlags: {},
      model: "qwen3:14b",
      onEvent: (event) => { if (event.type === "message" || event.type === "response") received.push(event.content); },
      onDone: done,
      onError: fail,
    });

    await finished;
    expect(received.join("")).toBe(`${expected}stream-tail`);
  });
});
