import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeSSEDelta, runEventTypeForSSE, streamChat } from "../sse-stream";

afterEach(() => vi.unstubAllGlobals());

describe("normalizeSSEDelta", () => {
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
