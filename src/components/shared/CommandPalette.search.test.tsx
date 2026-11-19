// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CommandPalette } from "./CommandPalette";
import { StatusBar } from "../layout/StatusBar";
import { useStore } from "../../lib/store";
import type { ChatMessage, Session } from "../../types/memex";

vi.mock("../../lib/conv-sync", () => ({ pushSession: vi.fn(), deleteRemoteSession: vi.fn(), archiveRemoteSession: vi.fn() }));

const msg = (id: string, role: "user" | "assistant", content: string): ChatMessage =>
  ({ id, role, content, events: [], timestamp: 1, mode: "chat" } as ChatMessage);
const session = (id: string, title: string, messages: ChatMessage[], extra: Partial<Session> = {}): Session =>
  ({ id, title, experience: "chat", createdAt: 1, updatedAt: 1, messages, ...extra } as Session);

beforeEach(() => {
  useStore.setState({
    commandPaletteOpen: false, activeTab: "settings", codeEnabled: false,
    sessions: [
      session("s-title", "Quarterly budget plan", [msg("m1", "user", "hello there")]),
      session("s-body", "Untitled chat", [msg("m2", "user", "remember the zebra migration timeline"), msg("m3", "assistant", "ok")]),
      session("s-code", "Zebra code refactor", [], { experience: "code", workspaceKey: "C:/proj" }),
    ],
    activeSessionIds: {},
  });
});
afterEach(() => { cleanup(); });

describe("global search in the command palette", () => {
  it("finds a conversation by title and opens it", async () => {
    const user = userEvent.setup();
    useStore.setState({ commandPaletteOpen: true });
    render(<CommandPalette />);
    await user.type(screen.getByRole("textbox", { name: /Search conversations/ }), "budget");
    await user.click(screen.getByRole("option", { name: /Quarterly budget plan/ }));
    expect(useStore.getState().activeSessionIds.chat).toBe("s-title");
    expect(useStore.getState().activeTab).toBe("chat");
    expect(useStore.getState().commandPaletteOpen).toBe(false);
  });

  it("finds a conversation by message text, shows the snippet, and opens it with Enter", async () => {
    const user = userEvent.setup();
    useStore.setState({ commandPaletteOpen: true });
    render(<CommandPalette />);
    await user.type(screen.getByRole("textbox", { name: /Search conversations/ }), "zebra migration");
    const option = screen.getByRole("option", { name: /Untitled chat/ });
    expect(option.textContent).toContain("zebra migration timeline");
    await user.keyboard("{Enter}");
    expect(useStore.getState().activeSessionIds.chat).toBe("s-body");
    expect(useStore.getState().activeTab).toBe("chat");
  });

  it("hides Code conversations while Code is off, and still lists command actions", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: /Search conversations/ });
    await user.type(input, "zebra");
    expect(screen.queryByRole("option", { name: /Zebra code refactor/ })).toBeNull();
    expect(screen.getByRole("option", { name: /Untitled chat/ })).toBeTruthy();
    await user.clear(input);
    await user.type(input, "arena");
    expect(screen.getByRole("option", { name: /Open Model Arena/ })).toBeTruthy();
  });
});

describe("command palette trigger", () => {
  it("is visible in the status bar with a shortcut hint and opens the palette", async () => {
    render(<StatusBar />);
    const trigger = screen.getByRole("button", { name: "Search conversations and commands" });
    expect(trigger.textContent).toMatch(/Ctrl\+K|⌘K/);
    expect(useStore.getState().commandPaletteOpen).toBe(false);
    await userEvent.setup().click(trigger);
    expect(useStore.getState().commandPaletteOpen).toBe(true);
  });
});
