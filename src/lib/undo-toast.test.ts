import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dismissUndoToast, getUndoToasts, resetUndoToasts, showUndoToast, undoToast, UNDO_WINDOW_MS } from "./undo-toast";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { resetUndoToasts(); vi.useRealTimers(); });

describe("undo toast", () => {
  it("commits after the window when nobody undoes", () => {
    const onUndo = vi.fn(); const onCommit = vi.fn();
    showUndoToast({ message: "Done", onUndo, onCommit });
    expect(getUndoToasts()).toHaveLength(1);
    vi.advanceTimersByTime(UNDO_WINDOW_MS - 1);
    expect(onCommit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onUndo).not.toHaveBeenCalled();
    expect(getUndoToasts()).toHaveLength(0);
  });

  it("undo runs onUndo, skips onCommit and cancels the timer", async () => {
    const onUndo = vi.fn(); const onCommit = vi.fn();
    const id = showUndoToast({ message: "Done", onUndo, onCommit });
    undoToast(id);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("showing a new toast commits the previous one; dismiss also commits", () => {
    const first = vi.fn(); const second = vi.fn();
    showUndoToast({ message: "one", onUndo: vi.fn(), onCommit: first });
    const id = showUndoToast({ message: "two", onUndo: vi.fn(), onCommit: second });
    expect(first).toHaveBeenCalledTimes(1);
    expect(getUndoToasts().map((t) => t.message)).toEqual(["two"]);
    dismissUndoToast(id);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
