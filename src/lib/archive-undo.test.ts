import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { archiveRemoteSession } = vi.hoisted(() => ({ archiveRemoteSession: vi.fn() }));
vi.mock("./conv-sync", () => ({ pushSession: vi.fn(), deleteRemoteSession: archiveRemoteSession, archiveRemoteSession }));

import { archiveSessionWithUndo } from "./archive-undo";
import { useStore } from "./store";
import { getUndoToasts, resetUndoToasts, undoToast, UNDO_WINDOW_MS } from "./undo-toast";

const mk = (id: string) => ({ id, title: `Chat ${id}`, messages: [], experience: "chat", createdAt: 1, updatedAt: 1 }) as any;

beforeEach(() => {
  vi.useFakeTimers();
  archiveRemoteSession.mockClear();
  useStore.setState({ sessions: [mk("a"), mk("b"), mk("c")], activeSessionIds: { chat: "b" } });
});
afterEach(() => { resetUndoToasts(); vi.useRealTimers(); });

describe("archiveSessionWithUndo", () => {
  it("removes locally at once but defers the remote archive", () => {
    expect(archiveSessionWithUndo("b")).toBe(true);
    expect(useStore.getState().sessions.map((s) => s.id)).toEqual(["a", "c"]);
    expect(useStore.getState().activeSessionIds.chat).toBeUndefined();
    expect(archiveRemoteSession).not.toHaveBeenCalled();
    expect(getUndoToasts()[0].message).toContain("Chat b");
  });

  it("undo restores the same session at its old position and active slot", async () => {
    archiveSessionWithUndo("b");
    undoToast(getUndoToasts()[0].id);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 50);
    expect(useStore.getState().sessions.map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(useStore.getState().activeSessionIds.chat).toBe("b");
    expect(archiveRemoteSession).not.toHaveBeenCalled();
  });

  it("a sync pull during the window does not resurrect it; after commit the remote archive runs once", () => {
    archiveSessionWithUndo("b");
    useStore.getState().mergeRemoteSessions([mk("b")]);
    expect(useStore.getState().sessions.map((s) => s.id)).toEqual(["a", "c"]);
    vi.advanceTimersByTime(UNDO_WINDOW_MS + 50);
    expect(archiveRemoteSession).toHaveBeenCalledTimes(1);
    expect(archiveRemoteSession).toHaveBeenCalledWith("b");
  });

  it("returns false for an unknown id", () => {
    expect(archiveSessionWithUndo("zzz")).toBe(false);
    expect(getUndoToasts()).toHaveLength(0);
  });
});
