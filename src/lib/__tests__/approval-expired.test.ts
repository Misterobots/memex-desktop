import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type StreamCb = (event: { kind: string; value?: unknown }) => void;
const h = vi.hoisted(() => ({ cb: null as null | ((event: { kind: string; value?: unknown }) => void) }));
const bridge = {
  permissions: { request: vi.fn() },
  api: {
    request: vi.fn(),
    stream: vi.fn((_id: string, _req: unknown, cb: StreamCb) => { h.cb = cb; return vi.fn(); }),
  },
};
vi.mock("../desktop", async (orig) => ({ ...(await orig<typeof import("../desktop")>()), desktop: () => bridge, isDesktop: () => true }));

import { streamChat } from "../sse-stream";
import { clearApprovals, decideApproval, useApprovals } from "../approvals";

const chunk = (delta: Record<string, unknown>) =>
  h.cb?.({ kind: "chunk", value: new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`) });

beforeEach(() => { clearApprovals(); h.cb = null; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function start() {
  const events: Array<{ type: string; content?: string; data?: Record<string, unknown> }> = [];
  const onError = vi.fn();
  const onDone = vi.fn();
  streamChat({
    messages: [{ role: "user", content: "run it" }], model: "qwen3:14b", mode: "code", modeFlags: {},
    sessionId: "s1", workspaceKey: "ws", onEvent: (e) => events.push(e as never), onDone, onError,
  });
  h.cb?.({ kind: "response", value: { status: 200 } });
  return { events, onError, onDone };
}

describe("an approval answered after the runtime stopped waiting", () => {
  it("reports the expiry, shows it as expired, then drops it, and the run keeps going", async () => {
    bridge.api.request.mockResolvedValue({ status: 404, body: "" });
    const { events, onError, onDone } = start();
    chunk({ type: "tool_approval_needed", tool_name: "bash", tool_call_id: "c1", tool_input: { command: "ls" } });
    await vi.waitFor(() => expect(useApprovals.getState().items).toHaveLength(1));

    // The stream is not blocked behind the approval: later content still arrives.
    chunk({ type: "content", content: "Carried on without it." });
    await vi.waitFor(() => expect(events.some((e) => e.content?.includes("Carried on without it."))).toBe(true));
    expect(useApprovals.getState().items[0]).toMatchObject({ callId: "c1", toolName: "bash", sessionId: "s1", workspaceKey: "ws", status: "pending" });

    vi.useFakeTimers();
    await decideApproval("c1", true, "once");
    expect(useApprovals.getState().items[0]?.status).toBe("expired");
    expect(events.some((e) => e.data?.type === "approval_expired")).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(useApprovals.getState().items).toHaveLength(0);

    vi.useRealTimers();
    h.cb?.({ kind: "done" });
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(onError).not.toHaveBeenCalled();
  });

  it("drops an unanswered approval when the stream ends", async () => {
    const { onDone } = start();
    chunk({ type: "tool_approval_needed", tool_name: "bash", tool_call_id: "c2", tool_input: {} });
    await vi.waitFor(() => expect(useApprovals.getState().items).toHaveLength(1));
    h.cb?.({ kind: "done" });
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(useApprovals.getState().items).toHaveLength(0);
  });
});
