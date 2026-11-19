// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  state: { session: null as any, streaming: true, drafts: {} as Record<string, string> },
  request: vi.fn(),
  grant: vi.fn(),
  sendSteer: vi.fn(async () => true),
}));

vi.mock("../../lib/store", () => {
  const snapshot = () => ({
    mode: "code", setMode: vi.fn(), createSession: vi.fn(() => "s1"), featureFlags: {},
    addMessage: vi.fn(), appendEvent: vi.fn(), applyStreamBatch: vi.fn(), updateMessageRunId: vi.fn(), setMessageUsage: vi.fn(),
    setStreaming: vi.fn(), streamingSessions: { s1: h.state.streaming }, stopStreams: { s1: undefined },
    activeSession: () => h.state.session, selectedModel: "default-model", workspaceRunPreferences: {}, cwd: "/workspace",
    workspaceDrafts: h.state.drafts,
  });
  const storeFn = (select?: (s: ReturnType<typeof snapshot>) => unknown) => (select ? select(snapshot()) : snapshot());
  storeFn.getState = () => ({
    activeSession: () => h.state.session, sessions: [] as unknown[], clearWorkspaceDraft: vi.fn(), setWorkspaceDraft: vi.fn(), workspaceDrafts: h.state.drafts,
  });
  return { useStore: storeFn, sessionScopeKey: () => "code:default", defaultRunPreferences: { outputDetail: "medium" } };
});
vi.mock("../../lib/desktop", async (orig) => ({
  ...(await orig<typeof import("../../lib/desktop")>()),
  desktop: () => ({ api: { request: h.request }, permissions: { grant: h.grant } }),
  isDesktop: () => true,
}));
vi.mock("../../lib/sse-stream", () => ({ streamChat: vi.fn(() => () => {}), runRoleModels: async () => ({}), runRoleRoutes: async () => ({}) }));
vi.mock("../../lib/dev-steer-api", async () => ({
  ...(await vi.importActual<typeof import("../../lib/dev-steer-api")>("../../lib/dev-steer-api")),
  sendSteer: h.sendSteer,
}));
vi.mock("./ModelPickerPopover", () => ({ ModelPickerPopover: () => <div /> }));
vi.mock("./ContextMeter", () => ({ ContextMeter: () => <div /> }));
vi.mock("../chat/VerbosityControl", () => ({ RunControls: () => <div /> }));

import { InputBar } from "./InputBar";
import { RunStatusBar } from "../chat/RunStatusBar";
import { summarizeApproval } from "./ApprovalPanel";
import { clearApprovals, pushApproval, useApprovals } from "../../lib/approvals";

const push = (callId: string, toolName: string, toolInput: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  act(() => { pushApproval({ callId, toolName, toolInput, sessionId: "s1", workspaceKey: "ws", ...extra }); });

const lastBody = () => JSON.parse((h.request.mock.calls.at(-1)![0] as { body: string }).body);
const lastUrl = () => (h.request.mock.calls.at(-1)![0] as { url: string }).url;
const panel = () => screen.getByTestId("approval-panel");

beforeEach(() => {
  h.state.session = {
    id: "s1",
    messages: [
      { id: "u1", role: "user", content: "go", timestamp: 1 },
      { id: "a1", role: "assistant", content: "", timestamp: 2, events: [{ type: "status", content: "Running", receivedAt: Date.now() - 4000 }] },
    ],
  };
  h.state.streaming = true;
  h.state.drafts = {};
  h.request.mockResolvedValue({ status: 200, body: "{}" });
  h.grant.mockResolvedValue(true);
  clearApprovals();
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); clearApprovals(); });

describe("approval panel in the composer", () => {
  it("replaces the text box while an approval waits and brings the draft back after", async () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    const textarea = view.container.querySelector("textarea") as HTMLTextAreaElement;
    act(() => { fireEvent.change(textarea, { target: { value: "half-written thought" } }); });

    push("c1", "bash", { command: "npm test" });
    expect(panel()).toBeTruthy();
    expect(view.container.querySelector("textarea[placeholder^='Steer']")).toBeNull();
    expect(screen.getByTestId("approval-command").textContent).toContain("npm test");

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Approve/ })); });
    expect(screen.queryByTestId("approval-panel")).toBeNull();
    const restored = view.container.querySelector("textarea") as HTMLTextAreaElement;
    expect(restored.value).toBe("half-written thought");
  });

  it("autofocuses, and Enter approves once (auto none)", async () => {
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    push("c1", "bash", { command: "ls" });
    expect(document.activeElement).toBe(panel());
    await act(async () => { fireEvent.keyDown(panel(), { key: "Enter" }); });
    expect(lastUrl()).toContain("/api/v1/dev/approve/c1");
    expect(lastBody()).toEqual({ auto: "none", tool_name: "bash", workspace_key: "ws" });
    expect(h.grant).not.toHaveBeenCalled();
    expect(useApprovals.getState().items).toHaveLength(0);
  });

  it("Esc denies", async () => {
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    push("c1", "bash", { command: "rm -rf x" });
    await act(async () => { fireEvent.keyDown(panel(), { key: "Escape" }); });
    expect(lastUrl()).toContain("/api/v1/dev/deny/c1");
    expect(lastBody().auto).toBe("none");
    expect(h.sendSteer).not.toHaveBeenCalled();
  });

  it("Always allow sends the scope, from the button and from the 2 / 3 keys", async () => {
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    push("c1", "write_file", { path: "a.txt", content: "hi" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Always allow this session/ })); });
    expect(h.grant).toHaveBeenCalledWith({ toolName: "write_file", scope: "session" });
    expect(lastBody().auto).toBe("session");

    push("c2", "write_file", { path: "b.txt", content: "hi" });
    await act(async () => { fireEvent.keyDown(panel(), { key: "3" }); });
    expect(lastUrl()).toContain("/approve/c2");
    expect(lastBody().auto).toBe("workspace");
  });

  it("a deny note is sent as a steer", async () => {
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    push("c1", "bash", { command: "git push --force" });
    fireEvent.change(screen.getByLabelText("Tell it what to do instead"), { target: { value: "push a branch instead" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Deny/ })); });
    expect(lastUrl()).toContain("/deny/c1");
    expect(h.sendSteer).toHaveBeenCalledWith("s1", "push a branch instead");
  });

  it("queues requests as 1 of N and advances after each answer", async () => {
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    push("c1", "bash", { command: "first" });
    push("c2", "bash", { command: "second" });
    expect(screen.getByTestId("approval-queue").textContent).toBe("1 of 2");
    expect(screen.getByTestId("approval-command").textContent).toContain("first");
    await act(async () => { fireEvent.keyDown(panel(), { key: "Enter" }); });
    expect(screen.queryByTestId("approval-queue")).toBeNull();
    expect(screen.getByTestId("approval-command").textContent).toContain("second");
  });

  it("ignores approvals that belong to another session", () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    act(() => { pushApproval({ callId: "x", toolName: "bash", toolInput: {}, sessionId: "other", workspaceKey: "ws" }); });
    expect(screen.queryByTestId("approval-panel")).toBeNull();
    expect(view.container.querySelector("textarea")).toBeTruthy();
  });

  it("shows an expired request briefly, then clears it", async () => {
    h.request.mockResolvedValue({ status: 404, body: "" });
    const onExpired = vi.fn();
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    push("c1", "bash", { command: "ls" }, { onExpired });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => { fireEvent.keyDown(panel(), { key: "Enter" }); });
    expect(screen.getByTestId("approval-expired")).toBeTruthy();
    expect(onExpired).toHaveBeenCalledWith({ toolName: "bash", callId: "c1" });
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.queryByTestId("approval-panel")).toBeNull();
  });

  it("keeps the full review form for install_tool, with no always-allow", async () => {
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    push("c1", "install_tool", { name: "ripgrep", purpose: "search code", source: "winget", command: "winget install ripgrep" });
    const form = screen.getByTestId("install-review");
    expect(form.textContent).toContain("ripgrep");
    expect(form.textContent).toContain("winget install ripgrep");
    expect(form.textContent).toContain("(not given)");
    expect(screen.queryByRole("button", { name: /Always allow/ })).toBeNull();
    await act(async () => { fireEvent.keyDown(panel(), { key: "2" }); });
    expect(h.request).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(panel(), { key: "Enter" }); });
    expect(lastUrl()).toContain("/approve/c1");
    expect(lastBody().auto).toBe("none");
  });

  it("the run status bar says it is waiting for approval, with a timer", () => {
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    expect(screen.queryByText("Waiting for your approval")).toBeNull();
    push("c1", "bash", { command: "ls" }, { receivedAt: Date.now() - 65_000 });
    expect(screen.getByText("Waiting for your approval")).toBeTruthy();
    expect(screen.getByTestId("run-status-waiting").textContent).toMatch(/1m|65|1:0/);
  });
});

describe("RunStatusBar", () => {
  it("shows the approval headline only while waiting", () => {
    const events = [{ type: "status", content: "Running tests", receivedAt: Date.now() - 3000 }] as never;
    const view = render(<RunStatusBar events={events} />);
    expect(screen.queryByText("Waiting for your approval")).toBeNull();
    view.rerender(<RunStatusBar events={events} waitingSince={Date.now() - 5000} />);
    expect(screen.getByText("Waiting for your approval")).toBeTruthy();
  });
});

describe("summarizeApproval", () => {
  it("reads the tool input into command, file, url or json", () => {
    expect(summarizeApproval("bash", { command: "ls -la", cwd: "/w" })).toMatchObject({ kind: "command", command: "ls -la", cwd: "/w" });
    expect(summarizeApproval("edit_file", { path: "a.ts", old_string: "a", new_string: "b" })).toMatchObject({ kind: "file", path: "a.ts", removed: "a", added: "b" });
    expect(summarizeApproval("write_file", { file_path: "b.ts", content: "x" })).toMatchObject({ kind: "file", path: "b.ts", content: "x" });
    expect(summarizeApproval("web_fetch", { url: "https://example.com" })).toEqual({ kind: "url", url: "https://example.com" });
    expect(summarizeApproval("mystery", { a: 1 })).toMatchObject({ kind: "json", json: expect.stringContaining('"a": 1') });
  });
});
