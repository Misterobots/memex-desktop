// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: null as any,
  addMessage: vi.fn((_id: string, m: any) => { h.session.messages.push(m); }),
  removeMessages: vi.fn((_id: string, ids: string[]) => { h.session.messages = h.session.messages.filter((m: any) => !ids.includes(m.id)); }),
  appendEvent: vi.fn(),
  setStreaming: vi.fn(),
  streamChat: vi.fn(),
  runRoleModels: vi.fn(async () => ({})),
}));

vi.mock("../../lib/store", () => {
  const snapshot = () => ({
    mode: "chat",
    setMode: vi.fn(),
    createSession: vi.fn(() => "s1"),
    featureFlags: {},
    addMessage: h.addMessage,
    appendEvent: h.appendEvent,
    applyStreamBatch: vi.fn(),
    updateMessageRunId: vi.fn(),
    setMessageUsage: vi.fn(),
    setStreaming: h.setStreaming,
    streamingSessions: {},
    stopStreams: {},
    activeSession: () => h.session,
    selectedModel: "default-model",
    workspaceRunPreferences: {},
    cwd: "/workspace",
    workspaceDrafts: {},
  });
  const storeFn = (select?: (s: ReturnType<typeof snapshot>) => unknown) => (select ? select(snapshot()) : snapshot());
  storeFn.getState = () => ({
    activeSession: () => h.session,
    sessions: [] as unknown[],
    removeMessages: h.removeMessages,
    clearWorkspaceDraft: vi.fn(),
    setWorkspaceDraft: vi.fn(),
    workspaceDrafts: {},
  });
  return { useStore: storeFn, sessionScopeKey: () => "chat:default", defaultRunPreferences: { outputDetail: "medium" } };
});
vi.mock("../../lib/desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/desktop")>()),
  isDesktop: () => false,
  desktop: () => ({
    fs: {
      stat: async () => ({ size: 12 }),
      readFile: async () => "hello world",
    },
  }),
}));
vi.mock("../../lib/sse-stream", () => ({
  streamChat: h.streamChat,
  runRoleModels: h.runRoleModels,
  runRoleRoutes: async () => ({}),
}));
vi.mock("./ModelPickerPopover", () => ({ ModelPickerPopover: () => <div /> }));
vi.mock("./ContextMeter", () => ({ ContextMeter: () => <div /> }));
vi.mock("../chat/VerbosityControl", () => ({ RunControls: () => <div /> }));

import { InputBar } from "./InputBar";

beforeEach(() => {
  h.session = { id: "s1", messages: [] };
  h.streamChat.mockImplementation(() => () => {});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const box = (view: ReturnType<typeof render>) => view.container.querySelector("textarea") as HTMLTextAreaElement;
const type = (view: ReturnType<typeof render>, value: string) => {
  const textarea = box(view);
  act(() => { fireEvent.change(textarea, { target: { value } }); });
  return textarea;
};
const send = (textarea: HTMLTextAreaElement) => act(() => { fireEvent.keyDown(textarea, { key: "Enter" }); });
const attach = async (view: ReturnType<typeof render>, path = "/workspace/notes.md") => {
  act(() => { window.dispatchEvent(new CustomEvent("chat:attach-file", { detail: path })); });
  await waitFor(() => expect(view.container.querySelector('[data-testid="composer-attachments"]')).not.toBeNull());
};

describe("failed send keeps the draft", () => {
  it("restores text and attachments when the stream fails before any event, and says why inline", async () => {
    const view = render(<InputBar />);
    await attach(view);
    const textarea = type(view, "please summarise this");
    send(textarea);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    // Cleared optimistically while the request is in flight.
    expect(textarea.value).toBe("");
    expect(view.container.querySelector('[data-testid="composer-attachments"]')).toBeNull();

    const { onError } = h.streamChat.mock.calls[0][0] as { onError: (e: Error) => void };
    act(() => onError(new Error("connection refused")));

    await waitFor(() => expect(textarea.value).toBe("please summarise this"));
    expect(view.container.querySelector('[data-testid="composer-attachments"]')?.textContent).toContain("notes.md");
    expect(screen.getByRole("alert").textContent).toContain("connection refused");
    expect(screen.getByRole("alert").textContent).toContain("restored");
  });

  it("keeps what was typed meanwhile and puts the failed draft ahead of it", async () => {
    const view = render(<InputBar />);
    const textarea = type(view, "first draft");
    send(textarea);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    type(view, "next thought");
    act(() => (h.streamChat.mock.calls[0][0] as any).onError(new Error("offline")));
    await waitFor(() => expect(textarea.value).toBe("first draft\n\nnext thought"));
  });

  it("does not restore when the run had already started streaming", async () => {
    const view = render(<InputBar />);
    const textarea = type(view, "long task");
    send(textarea);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    const opts = h.streamChat.mock.calls[0][0] as any;
    act(() => { opts.onEvent({ type: "message", content: "partial" }); opts.onError(new Error("dropped")); });
    expect(textarea.value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("removes the optimistic messages on a pre-start failure so a resend yields one user message", async () => {
    const view = render(<InputBar />);
    const textarea = type(view, "once only");
    send(textarea);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    expect(h.session.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    act(() => (h.streamChat.mock.calls[0][0] as any).onError(new Error("offline")));
    await waitFor(() => expect(textarea.value).toBe("once only"));
    expect(h.session.messages).toEqual([]);
    send(textarea);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(2));
    expect(h.session.messages.filter((m: any) => m.role === "user")).toHaveLength(1);
  });

  it("keeps the messages when the error comes after the run started", async () => {
    const view = render(<InputBar />);
    send(type(view, "long task"));
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    const opts = h.streamChat.mock.calls[0][0] as any;
    act(() => { opts.onEvent({ type: "message", content: "partial" }); opts.onError(new Error("dropped")); });
    expect(h.removeMessages).not.toHaveBeenCalled();
    expect(h.session.messages).toHaveLength(2);
  });

  it("removes the messages when setup throws before the stream is created", async () => {
    h.runRoleModels.mockRejectedValueOnce(new Error("role lookup failed"));
    const view = render(<InputBar />);
    send(type(view, "do it"));
    await waitFor(() => expect(box(view).value).toBe("do it"));
    expect(h.session.messages).toEqual([]);
  });

  it("restores when setup throws before the stream is created", async () => {
    h.runRoleModels.mockRejectedValueOnce(new Error("role lookup failed"));
    const view = render(<InputBar />);
    const textarea = type(view, "do it");
    // Role setup only runs outside Code mode; "chat" does.
    send(textarea);
    await waitFor(() => expect(textarea.value).toBe("do it"));
    expect(h.streamChat).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("role lookup failed");
  });
});

describe("prefill does not clobber typing", () => {
  it("fills an empty composer exactly as before", () => {
    const view = render(<InputBar />);
    act(() => { window.dispatchEvent(new CustomEvent("chat:prefill", { detail: "Retry: fix the bug" })); });
    expect(box(view).value).toBe("Retry: fix the bug");
  });

  it("appends to typed text instead of replacing it", () => {
    const view = render(<InputBar />);
    type(view, "half-written thought");
    act(() => { window.dispatchEvent(new CustomEvent("chat:prefill", { detail: "Retry: fix the bug" })); });
    expect(box(view).value).toBe("half-written thought\n\nRetry: fix the bug");
  });

  it("applies the prefillText prop the same way", () => {
    const view = render(<InputBar />);
    type(view, "typed");
    view.rerender(<InputBar prefillText="from prop" />);
    expect(box(view).value).toBe("typed\n\nfrom prop");
  });
});

describe("coordinator resume handoff", () => {
  const resume = () => act(() => { window.dispatchEvent(new CustomEvent("chat:coordinator-resume", { detail: { sessionId: "s1", coordination_id: "c9", replay_worker_ids: ["w1"] } })); });

  it("fills an empty composer with the exact recovery sentence and sends it as a resume", async () => {
    const view = render(<InputBar />);
    resume();
    const textarea = box(view);
    expect(textarea.value).toBe("Resume interrupted coordination c9");
    send(textarea);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    expect((h.streamChat.mock.calls[0][0] as any).coordinatorResume).toMatchObject({ coordination_id: "c9" });
  });

  it("keeps typed text, appends the sentence, and still triggers recovery", async () => {
    const view = render(<InputBar />);
    const textarea = type(view, "my own notes");
    resume();
    expect(textarea.value).toBe("my own notes\n\nResume interrupted coordination c9");
    send(textarea);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    expect((h.streamChat.mock.calls[0][0] as any).coordinatorResume).toMatchObject({ coordination_id: "c9" });
  });
});
