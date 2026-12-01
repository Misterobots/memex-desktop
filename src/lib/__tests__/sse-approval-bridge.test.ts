import { afterEach, describe, expect, it, vi } from "vitest";

const delta = (d: Record<string, unknown>) => new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`);

describe("desktop DevHarness approval bridge", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    vi.resetModules();
  });

  it("queues the approval for the composer panel and forwards the decision with workspace scope", async () => {
    const request = vi.fn().mockResolvedValue({ status: 200, body: "{}" });
    const permission = vi.fn();
    const grant = vi.fn().mockResolvedValue(true);
    const stream = vi.fn((_id, requestInfo, onEvent) => {
      onEvent({ kind: "response", value: { status: 200 } });
      onEvent({ kind: "chunk", value: delta({
        type: "tool_approval_needed", content: "Approval required: write_file",
        tool_name: "write_file", tool_input: { path: "a.txt" }, tool_call_id: "call-1",
      }) });
      expect(JSON.parse(requestInfo.body).workspace_key).toBe("C:/workspace");
      return vi.fn();
    });
    (globalThis as { window?: unknown }).window = {
      memex: { isDesktop: true, api: { request, stream }, permissions: { request: permission, check: vi.fn().mockResolvedValue(null), grant } },
    };

    const { streamChat } = await import("../sse-stream");
    const { useApprovals, decideApproval } = await import("../approvals");
    streamChat({
      messages: [{ role: "user", content: "edit" }], mode: "swarm", model: "swarm",
      modeFlags: { dev_mode: true }, sessionId: "session-1", workspaceKey: "C:/workspace",
      onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });

    await vi.waitFor(() => expect(useApprovals.getState().items).toHaveLength(1));
    // No popup, and nothing is sent until the user answers.
    expect(permission).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(useApprovals.getState().items[0]).toMatchObject({
      callId: "call-1", toolName: "write_file", toolInput: { path: "a.txt" }, sessionId: "session-1", workspaceKey: "C:/workspace",
    });

    await decideApproval("call-1", true, "workspace");
    expect(grant).toHaveBeenCalledWith({ toolName: "write_file", scope: "workspace" });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      url: expect.stringContaining("/api/v1/dev/approve/call-1"),
      body: JSON.stringify({ auto: "workspace", tool_name: "write_file", workspace_key: "C:/workspace" }),
    }));
    expect(useApprovals.getState().items).toHaveLength(0);
  });

  it("answers at once from a remembered grant without showing a panel", async () => {
    const request = vi.fn().mockResolvedValue({ status: 200, body: "{}" });
    const stream = vi.fn((_id, _info, onEvent) => {
      onEvent({ kind: "response", value: { status: 200 } });
      onEvent({ kind: "chunk", value: delta({ type: "tool_approval_needed", tool_name: "write_file", tool_call_id: "call-r" }) });
      return vi.fn();
    });
    (globalThis as { window?: unknown }).window = {
      memex: { isDesktop: true, api: { request, stream }, permissions: { check: vi.fn().mockResolvedValue("session"), grant: vi.fn().mockResolvedValue(true) } },
    };
    const { streamChat } = await import("../sse-stream");
    streamChat({ messages: [{ role: "user", content: "edit" }], mode: "swarm", model: "swarm", modeFlags: {}, sessionId: "s", onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() });
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining("/api/v1/dev/approve/call-r"),
      body: expect.stringContaining('"auto":"session"'),
    })));
  });

  it("does not hold the run open on an approval, so the run closes on its own", async () => {
    const stream = vi.fn((_id, _info, onEvent) => {
      onEvent({ kind: "response", value: { status: 200 } });
      onEvent({ kind: "chunk", value: delta({ type: "tool_approval_needed", tool_name: "write_file", tool_call_id: "call-ordered" }) });
      onEvent({ kind: "done" });
      return vi.fn();
    });
    (globalThis as { window?: unknown }).window = {
      memex: { isDesktop: true, api: { request: vi.fn().mockResolvedValue({ status: 200, body: "{}" }), stream }, permissions: {} },
    };
    const { streamChat } = await import("../sse-stream");
    const onDone = vi.fn();
    streamChat({ messages: [{ role: "user", content: "edit" }], mode: "swarm", model: "swarm", modeFlags: {}, onEvent: vi.fn(), onDone, onError: vi.fn() });
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
  });
});
