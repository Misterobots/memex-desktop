// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SessionList } from "./SessionList";
import { UndoToastHost } from "../shared/UndoToastHost";
import { useStore } from "../../lib/store";
import { resetUndoToasts, UNDO_WINDOW_MS } from "../../lib/undo-toast";

const { archiveRemoteSession } = vi.hoisted(() => ({ archiveRemoteSession: vi.fn() }));
vi.mock("../../lib/conv-sync", () => ({ pushSession: vi.fn(), deleteRemoteSession: archiveRemoteSession, archiveRemoteSession }));

const session = { id: "s1", title: "Quarterly plan", messages: [], experience: "chat", createdAt: Date.now(), updatedAt: Date.now() } as any;

beforeEach(() => {
  vi.useFakeTimers();
  archiveRemoteSession.mockClear();
  useStore.setState({ sessions: [session], activeSessionIds: { chat: "s1" } });
});
afterEach(() => { cleanup(); resetUndoToasts(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("SessionList Archive", () => {
  it("archives without a blocking confirm, offers Undo, and Undo restores the conversation", () => {
    const confirm = vi.spyOn(window, "confirm");
    render(<><SessionList /><UndoToastHost /></>);
    fireEvent.click(screen.getByRole("button", { name: /Archive conversation: Quarterly plan/ }));
    expect(confirm).not.toHaveBeenCalled();
    expect(useStore.getState().sessions).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toContain("Quarterly plan");
    // Nothing is sent to the backend while the undo window is open.
    expect(archiveRemoteSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    act(() => { vi.advanceTimersByTime(UNDO_WINDOW_MS + 100); });
    expect(useStore.getState().sessions.map((s) => s.id)).toEqual(["s1"]);
    expect(useStore.getState().activeSessionIds.chat).toBe("s1");
    expect(archiveRemoteSession).not.toHaveBeenCalled();
  });

  it("archives remotely once the undo window passes", () => {
    render(<><SessionList /><UndoToastHost /></>);
    fireEvent.click(screen.getByRole("button", { name: /Archive conversation: Quarterly plan/ }));
    act(() => { vi.advanceTimersByTime(UNDO_WINDOW_MS + 100); });
    expect(archiveRemoteSession).toHaveBeenCalledWith("s1");
    expect(screen.queryByRole("status")).toBeNull();
    expect(useStore.getState().sessions).toHaveLength(0);
  });
});
