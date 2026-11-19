// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({ state: { session: null as any, streaming: false } }));
vi.mock("../../lib/store", () => ({
  sessionScopeKey: () => "chat",
  useStore: (selector?: (s: any) => any) => {
    const s = {
      activeSession: () => state.session,
      streamingSessions: state.streaming ? { [state.session?.id ?? ""]: true } : {},
      workspaceDisplayModes: {},
    };
    return selector ? selector(s) : s;
  },
}));
vi.mock("./MessageBubble", () => ({ MessageBubble: () => <div /> }));

import { ConversationPane } from "./ConversationPane";

const message = (id: string, role: "user" | "assistant") => ({
  id, role, content: id, events: [], timestamp: Date.now(), mode: "chat" as const,
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); state.session = null; state.streaming = false; });

describe("ConversationPane scroll anchoring", () => {
  it("follows layout growth without a token update and respects a reader scrolling away", () => {
    let resized = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { callback(); return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    state.session = { id: "resize", messages: [message("user", "user"), message("assistant", "assistant")] };
    state.streaming = true;
    const view = render(<ConversationPane />);
    const scroller = view.container.querySelector(".overflow-y-auto") as HTMLDivElement;
    Object.defineProperties(scroller, { scrollHeight: { configurable: true, value: 1800 }, clientHeight: { configurable: true, value: 600 } });
    act(() => resized());
    expect(scroller.scrollTop).toBe(1800);
    act(() => { scroller.scrollTop = 100; fireEvent.scroll(scroller); resized(); });
    expect(scroller.scrollTop).toBe(100);
  });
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

  it("does not force scrollTop to the bottom on streaming response updates", () => {
    state.session = {
      id: "chat-2",
      messages: [message("user-1", "user"), message("assistant-1", "assistant")],
    };
    const view = render(<ConversationPane />);
    const scroller = view.container.querySelector(".overflow-y-auto") as HTMLDivElement;
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 600 },
    });

    // Reader is at scrollTop 600 (initially at bottom of 1200px container).
    act(() => { scroller.scrollTop = 600; });

    // As the assistant streams more content and scrollHeight grows to 2000px,
    // scrollTop stays at 600 instead of jumping to 2000 on every update.
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2000 });
    state.session = {
      ...state.session,
      messages: [
        state.session.messages[0],
        { ...state.session.messages[1], content: "Streaming longer content...", events: [{ type: "status", content: "working" }] },
      ],
    };
    act(() => { view.rerender(<ConversationPane />); });
    expect(scroller.scrollTop).toBe(600);
    expect(view.container.querySelector('[aria-label="Jump to latest activity"]')).not.toBeNull();
  });

  it("auto-scrolls with the stream while reader is at the bottom, but preserves position if navigated off", () => {
    state.session = {
      id: "chat-3",
      messages: [message("user-1", "user"), message("assistant-1", "assistant")],
    };
    state.streaming = true;
    const view = render(<ConversationPane />);
    const scroller = view.container.querySelector(".overflow-y-auto") as HTMLDivElement;
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 600 },
    });

    // Reader is initially at bottom (atLatest is true).
    // As stream grows, it auto-scrolls to new bottom.
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1800 });
    state.session = {
      ...state.session,
      messages: [
        state.session.messages[0],
        { ...state.session.messages[1], content: "Stream token 1...", events: [{ type: "content", content: "tok1" }] },
      ],
    };
    act(() => { view.rerender(<ConversationPane />); });
    expect(scroller.scrollTop).toBe(1800);

    // Reader scrolls up away from the bottom (navigates off).
    act(() => { scroller.scrollTop = 300; fireEvent.scroll(scroller); });
    expect(scroller.scrollTop).toBe(300);

    // As stream continues to grow, reader position is preserved (no yank down).
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2400 });
    state.session = {
      ...state.session,
      messages: [
        state.session.messages[0],
        { ...state.session.messages[1], content: "Stream token 2...", events: [{ type: "content", content: "tok2" }] },
      ],
    };
    act(() => { view.rerender(<ConversationPane />); });
    expect(scroller.scrollTop).toBe(300);
  });
});
