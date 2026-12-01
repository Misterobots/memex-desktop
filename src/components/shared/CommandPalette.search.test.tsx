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

describe("palette also searches settings sections and memories", () => {
  it("jumps to a settings section by title or keyword", async () => {
    const user = userEvent.setup();
    useStore.setState({ commandPaletteOpen: true, activeTab: "chat" });
    render(<CommandPalette />);
    await user.type(screen.getByRole("textbox", { name: /Search conversations/ }), "gpu lanes");
    await user.click(screen.getByRole("option", { name: /Settings: GPU lanes/ }));
    expect(useStore.getState().activeTab).toBe("settings");
    expect(useStore.getState().commandPaletteOpen).toBe(false);
    const { consumePendingSettingsSection } = await import("../../lib/settings-sections");
    expect(consumePendingSettingsSection()).toBe("GPU lanes");
  });

  it("offers matching memories after a pause and opens the Memory tab searched", async () => {
    const memory = await import("../../lib/memory-search");
    const spy = vi.spyOn(memory, "searchMemories").mockResolvedValue([{ id: "m1", content: "The staging database password rotates monthly" }]);
    const user = userEvent.setup();
    useStore.setState({ commandPaletteOpen: true, activeTab: "chat" });
    render(<CommandPalette />);
    await user.type(screen.getByRole("textbox", { name: /Search conversations/ }), "rotates");
    const option = await screen.findByRole("option", { name: /staging database password/ });
    expect(spy).toHaveBeenCalled();
    expect(option.textContent).toContain("Memory");
    await user.click(option);
    expect(useStore.getState().activeTab).toBe("memory");
    expect(memory.consumePendingMemoryQuery()).toBe("rotates");
    spy.mockRestore();
  });

  it("finds team specs and role lessons (plan D4) and lands on them in Agents", async () => {
    const specs = await import("../../lib/specs-api");
    const lessons = await import("../../lib/lessons-api");
    const search = await import("../../lib/agent-search");
    search.resetAgentSearch();
    const team = { ref: "user:release-crew", id: "release-crew", name: "Release crew", namespace: "user", editable: true, issues: [] };
    const s1 = vi.spyOn(specs, "listSpecs").mockResolvedValue({ ok: true, value: { agents: [], teams: [team], load_errors: [] } });
    const s2 = vi.spyOn(lessons, "listLessons").mockImplementation(async (role: string) => ({ ok: true, value: { agent_ref: `core:${role}`,
      lessons: role === "coder" ? [{ key: "k1", lesson: "Run the release checklist before tagging" }, { key: "k2", lesson: "release notes old", retired: true }] : [] } }));
    const user = userEvent.setup();
    useStore.setState({ commandPaletteOpen: true, activeTab: "chat", codeEnabled: true });
    render(<CommandPalette />);
    await user.type(screen.getByRole("textbox", { name: /Search conversations/ }), "release");
    const teamOption = await screen.findByRole("option", { name: /Release crew/ });
    expect(teamOption.textContent).toContain("user:release-crew");
    expect(await screen.findByRole("option", { name: /release checklist/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /release notes old/ })).toBeNull();
    await user.click(teamOption);
    expect(useStore.getState().activeTab).toBe("loadout");
    expect(search.peekAgentsTarget()).toEqual({ section: "teams", ref: "user:release-crew" });
    expect(search.consumeAgentsTarget("teams")?.ref).toBe("user:release-crew");
    s1.mockRestore(); s2.mockRestore();
  });
});
