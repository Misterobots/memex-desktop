// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({ state: { session: null as any } }));
vi.mock("../../lib/store", () => ({
  sessionScopeKey: () => "chat",
  useStore: () => ({
    activeSession: () => state.session,
    streamingSessions: {},
    workspaceDisplayModes: {},
  }),
}));
vi.mock("./MessageBubble", () => ({ MessageBubble: () => <div /> }));

import { ConversationPane } from "./ConversationPane";

const message = (id: string, role: "user" | "assistant") => ({
  id, role, content: id, events: [], timestamp: Date.now(), mode: "chat" as const,
});

afterEach(() => { cleanup(); state.session = null; });

describe("ConversationPane scroll anchoring", () => {
  it("preserves a reader's position for an arriving assistant reply but follows a sent user message", () => {
    state.session = { id: "chat-1", messages: [message("user-1", "user")] };
    const view = render(<ConversationPane />);
    const scroller = view.container.querySelector(".overflow-y-auto") as HTMLDivElement;
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 600 },
    });

    act(() => { scroller.scrollTop = 100; fireEvent.scroll(scroller); });
    state.session = { ...state.session, messages: [...state.session.messages, message("assistant-1", "assistant")] };
    act(() => { view.rerender(<ConversationPane />); });
    expect(scroller.scrollTop).toBe(100);

    state.session = { ...state.session, messages: [...state.session.messages, message("user-2", "user")] };
    act(() => { view.rerender(<ConversationPane />); });
    expect(scroller.scrollTop).toBe(1200);
  });
});
