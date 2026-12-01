// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  state: {
    session: null as any,
    streaming: false,
    drafts: {} as Record<string, string>,
  },
  addMessage: vi.fn(),
  appendEvent: vi.fn(),
  setStreaming: vi.fn(),
  stopStream: vi.fn(),
  streamChat: vi.fn(() => () => {}),
  sendSteer: vi.fn(async () => true),
}));

vi.mock("../../lib/store", () => {
  const snapshot = () => ({
    mode: "code",
    setMode: vi.fn(),
    createSession: vi.fn(() => "s1"),
    featureFlags: {},
    addMessage: h.addMessage,
    appendEvent: h.appendEvent,
    applyStreamBatch: vi.fn(),
    updateMessageRunId: vi.fn(),
    setMessageUsage: vi.fn(),
    setStreaming: h.setStreaming,
    streamingSessions: { s1: h.state.streaming },
    stopStreams: { s1: h.state.streaming ? h.stopStream : undefined },
    activeSession: () => h.state.session,
    selectedModel: "default-model",
    workspaceRunPreferences: {},
    cwd: "/workspace",
    workspaceDrafts: h.state.drafts,
  });
  const storeFn = (select?: (s: ReturnType<typeof snapshot>) => unknown) => (select ? select(snapshot()) : snapshot());
  storeFn.getState = () => ({
    activeSession: () => h.state.session,
    sessions: [] as unknown[],
    clearWorkspaceDraft: vi.fn(),
    setWorkspaceDraft: vi.fn(),
    workspaceDrafts: h.state.drafts,
  });
  return { useStore: storeFn, sessionScopeKey: () => "code:default", defaultRunPreferences: { outputDetail: "medium" } };
});
vi.mock("../../lib/desktop", () => ({ desktop: () => null, isDesktop: () => false }));
vi.mock("../../lib/sse-stream", () => ({
  streamChat: h.streamChat,
  runRoleModels: async () => ({}),
  runRoleRoutes: async () => ({}),
}));
vi.mock("../../lib/dev-steer-api", async () => ({
  ...(await vi.importActual<typeof import("../../lib/dev-steer-api")>("../../lib/dev-steer-api")),
  sendSteer: h.sendSteer,
}));
vi.mock("./ModelPickerPopover", () => ({ ModelPickerPopover: () => <div /> }));
vi.mock("./ContextMeter", () => ({ ContextMeter: () => <div /> }));
vi.mock("../chat/VerbosityControl", () => ({ RunControls: () => <div /> }));

import { InputBar } from "./InputBar";

const assistantEvents = [
  { type: "status", content: "Reading src/App.tsx", receivedAt: Date.now() - 5000 },
  { type: "status", content: "Updated task plan.", receivedAt: Date.now() - 2000, data: { type: "todo", todos: [
    { content: "Read the file", status: "completed" }, { content: "Edit it", status: "in_progress" },
  ] } },
];

const session = () => ({
  id: "s1",
  messages: [
    { id: "u1", role: "user", content: "Do the thing", timestamp: 1 },
    { id: "a1", role: "assistant", content: "", events: assistantEvents, timestamp: 2 },
  ],
});

beforeEach(() => {
  h.state.session = session();
  h.state.streaming = true;
  h.state.drafts = {};
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const type = (view: ReturnType<typeof render>, value: string) => {
  const textarea = view.container.querySelector("textarea") as HTMLTextAreaElement;
  act(() => { fireEvent.change(textarea, { target: { value } }); });
  return textarea;
};
const enter = (textarea: HTMLTextAreaElement) => act(() => { fireEvent.keyDown(textarea, { key: "Enter" }); });
const radio = (name: string) => screen.getByRole("radio", { name });

describe("mid-run segmented control", () => {
  it("offers Steer, Queue next and Interrupt only while a run is streaming, with Steer selected for Code", () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    expect(screen.getByRole("radiogroup", { name: /during a run/i })).toBeTruthy();
    expect(radio("Steer").getAttribute("aria-checked")).toBe("true");
    expect(radio("Queue next").getAttribute("aria-checked")).toBe("false");
    expect(radio("Interrupt").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTitle("Stop")).toBeTruthy();
    h.state.streaming = false;
    view.rerender(<InputBar extraFlags={{ dev_mode: true }} />);
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("disables Steer outside Code and falls back to Interrupt", () => {
    render(<InputBar />);
    expect((radio("Steer") as HTMLButtonElement).disabled).toBe(true);
    expect(radio("Interrupt").getAttribute("aria-checked")).toBe("true");
  });

  it("Steer sends the text to the running agent and leaves the run going", async () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    const textarea = type(view, "only touch src/");
    enter(textarea);
    await waitFor(() => expect(h.sendSteer).toHaveBeenCalledWith("s1", "only touch src/"));
    await waitFor(() => expect(textarea.value).toBe(""));
    expect(h.stopStream).not.toHaveBeenCalled();
    expect(h.appendEvent).toHaveBeenCalledWith("s1", "a1", expect.objectContaining({ data: { type: "steer_sent" } }));
  });

  it("Interrupt stops the run and then sends the text as the next turn", async () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    fireEvent.click(radio("Interrupt"));
    const textarea = type(view, "switch to plan B");
    enter(textarea);
    expect(h.stopStream).toHaveBeenCalledTimes(1);
    expect(h.setStreaming).toHaveBeenCalledWith("s1", false);
    // The store clears the streaming flag; the held text is then submitted.
    h.state.streaming = false;
    view.rerender(<InputBar extraFlags={{ dev_mode: true }} />);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    expect(h.addMessage).toHaveBeenCalledWith("s1", expect.objectContaining({ role: "user", content: "switch to plan B" }));
  });
});

describe("Queue next", () => {
  it("holds the text as a removable chip without touching the run", () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    fireEvent.click(radio("Queue next"));
    const textarea = type(view, "then run the tests");
    enter(textarea);
    const chips = screen.getByTestId("queued-messages");
    expect(within(chips).getByText("then run the tests")).toBeTruthy();
    expect(textarea.value).toBe("");
    expect(h.stopStream).not.toHaveBeenCalled();
    expect(h.sendSteer).not.toHaveBeenCalled();
    expect(h.streamChat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Remove queued message"));
    expect(screen.queryByTestId("queued-messages")).toBeNull();
  });

  it("sends the queued text automatically when the run finishes", async () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    fireEvent.click(radio("Queue next"));
    enter(type(view, "then run the tests"));
    expect(h.streamChat).not.toHaveBeenCalled();

    h.state.streaming = false;
    view.rerender(<InputBar extraFlags={{ dev_mode: true }} />);

    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    expect(h.addMessage).toHaveBeenCalledWith("s1", expect.objectContaining({ role: "user", content: "then run the tests" }));
    expect(screen.queryByTestId("queued-messages")).toBeNull();
  });

  it("does not disturb what the user is typing when the queued message is sent", async () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    fireEvent.click(radio("Queue next"));
    enter(type(view, "queued one"));
    const textarea = type(view, "half-written thought");
    h.state.streaming = false;
    view.rerender(<InputBar extraFlags={{ dev_mode: true }} />);
    await waitFor(() => expect(h.streamChat).toHaveBeenCalledTimes(1));
    expect(textarea.value).toBe("half-written thought");
  });

  it("returns queued text to the composer when the user presses Stop", () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    fireEvent.click(radio("Queue next"));
    enter(type(view, "later please"));
    fireEvent.click(screen.getByTitle("Stop"));
    expect((view.container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("later please");
    expect(screen.queryByTestId("queued-messages")).toBeNull();
  });
});

describe("docked run status strip", () => {
  it("docks the live status to the composer while the session streams", () => {
    const view = render(<InputBar extraFlags={{ dev_mode: true }} />);
    const strip = screen.getByRole("status", { name: "Run status" });
    expect(strip.textContent).toContain("1/2");
    expect(strip.textContent).toContain("Edit it");
    // It sits above the input card, inside the composer, not in the reply.
    const composer = view.container.querySelector(".memex-composer")!;
    expect(composer.contains(strip)).toBe(true);
    expect(strip.compareDocumentPosition(view.container.querySelector("textarea")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens the full plan upward from the strip", () => {
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    expect(screen.queryByTestId("run-status-plan")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /1\/2/ }));
    expect(screen.getByTestId("run-status-plan").textContent).toContain("Read the file");
  });

  it("is gone when the run is not streaming", () => {
    h.state.streaming = false;
    render(<InputBar extraFlags={{ dev_mode: true }} />);
    expect(screen.queryByRole("status", { name: "Run status" })).toBeNull();
  });
});

describe("keyboard hint", () => {
  it("shows only while the box is empty and focused", () => {
    h.state.streaming = false;
    const view = render(<InputBar />);
    const textarea = view.container.querySelector("textarea") as HTMLTextAreaElement;
    expect(screen.queryByTestId("composer-hint")).toBeNull();
    act(() => { fireEvent.focus(textarea); });
    expect(screen.getByTestId("composer-hint").textContent).toContain("Shift+Enter");
    type(view, "hello");
    expect(screen.queryByTestId("composer-hint")).toBeNull();
  });
});
