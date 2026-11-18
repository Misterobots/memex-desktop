// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({
  state: {
    session: null as any,
    workspaceDrafts: {} as Record<string, string>,
  },
}));

vi.mock("../../lib/store", () => {
  const snapshot = () => ({
    mode: "chat",
    setMode: vi.fn(),
    createSession: vi.fn(),
    featureFlags: {},
    addMessage: vi.fn(),
    appendEvent: vi.fn(),
    applyStreamBatch: vi.fn(),
    updateMessageRunId: vi.fn(),
    setMessageUsage: vi.fn(),
    setStreaming: vi.fn(),
    streamingSessions: {},
    stopStreams: {},
    activeSession: () => state.session,
    selectedModel: "default-model",
    workspaceRunPreferences: {},
    cwd: "/workspace",
    workspaceDrafts: state.workspaceDrafts,
  });
  const storeFn = (select?: (s: ReturnType<typeof snapshot>) => unknown) => (select ? select(snapshot()) : snapshot());
  storeFn.getState = () => ({
    activeSession: () => state.session,
    clearWorkspaceDraft: vi.fn(),
    setWorkspaceDraft: vi.fn(),
    workspaceDrafts: state.workspaceDrafts,
  });
  return {
    useStore: storeFn,
    sessionScopeKey: () => "chat:default",
    defaultRunPreferences: { outputDetail: "balanced" },
  };
});

vi.mock("../../lib/desktop", () => ({
  desktop: () => null,
  isDesktop: () => false,
}));

vi.mock("./ModelPickerPopover", () => ({ ModelPickerPopover: () => <div data-testid="model-picker" /> }));
vi.mock("./ContextMeter", () => ({ ContextMeter: () => <div data-testid="context-meter" /> }));
vi.mock("../chat/VerbosityControl", () => ({ RunControls: () => <div data-testid="run-controls" /> }));

import { InputBar } from "./InputBar";

afterEach(() => {
  cleanup();
  state.session = null;
  state.workspaceDrafts = {};
});

describe("InputBar ArrowUp history recall", () => {
  it("fills with the last sent user message when pressing ArrowUp in an empty composer", () => {
    state.session = {
      id: "session-1",
      messages: [
        { id: "m1", role: "user", content: "First question", timestamp: 1000 },
        { id: "m2", role: "assistant", content: "First answer", timestamp: 1001 },
        { id: "m3", role: "user", content: "Second prompt: investigate bug", timestamp: 1002 },
        { id: "m4", role: "assistant", content: "Second answer", timestamp: 1003 },
      ],
    };

    const view = render(<InputBar />);
    const textarea = view.container.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.value).toBe("");

    // Press ArrowUp in empty composer
    act(() => {
      fireEvent.keyDown(textarea, { key: "ArrowUp" });
    });

    // Should fill with the latest user message
    expect(textarea.value).toBe("Second prompt: investigate bug");

    // Press ArrowUp again -> should cycle to older message
    act(() => {
      fireEvent.keyDown(textarea, { key: "ArrowUp" });
    });
    expect(textarea.value).toBe("First question");

    // Press ArrowDown -> should cycle forward
    act(() => {
      fireEvent.keyDown(textarea, { key: "ArrowDown" });
    });
    expect(textarea.value).toBe("Second prompt: investigate bug");

    // Press ArrowDown again -> should restore initial empty draft
    act(() => {
      fireEvent.keyDown(textarea, { key: "ArrowDown" });
    });
    expect(textarea.value).toBe("");
  });

  it("does not trigger history recall when cursor is not at start of multiline text", () => {
    state.session = {
      id: "session-1",
      messages: [
        { id: "m1", role: "user", content: "Earlier prompt", timestamp: 1000 },
      ],
    };

    const view = render(<InputBar />);
    const textarea = view.container.querySelector("textarea") as HTMLTextAreaElement;

    // Type some text and set cursor in the middle
    act(() => {
      fireEvent.change(textarea, { target: { value: "some existing text" } });
    });
    textarea.selectionStart = 5;
    textarea.selectionEnd = 5;

    act(() => {
      fireEvent.keyDown(textarea, { key: "ArrowUp" });
    });

    // Existing text should remain untouched
    expect(textarea.value).toBe("some existing text");
  });
});
