// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PioneersBadge, badgeStorageKey, clampBadgePosition } from "./PioneersBadge";
import type { MessageEvent } from "../../types/memex";

const roster = (states: string[]): MessageEvent[] => [{
  type: "log", content: "", receivedAt: 1,
  data: { type: "swarm_task_list", workers: states.map((state, i) => ({ worker_id: `w${i}`, role: "coder", pioneer_name: `P${i}`, task: "t", state })) },
}];

const KEY = badgeStorageKey("ws");
const badge = () => screen.getByTestId("pioneers-badge");
const pos = () => ({ right: parseInt(badge().style.right, 10), bottom: parseInt(badge().style.bottom, 10) });

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
});
afterEach(() => cleanup());

function drag(from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(badge(), { clientX: from[0], clientY: from[1], button: 0 });
  fireEvent.pointerMove(window, { clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(window, { clientX: to[0], clientY: to[1] });
}

describe("PioneersBadge", () => {
  it("shows live working/done/failed counts while collapsed and updates with new events", () => {
    const { rerender } = render(<PioneersBadge events={roster(["running", "running", "running"])} active workspaceKey="ws" onOpen={() => {}} />);
    expect(screen.getByText("3 agents working")).toBeTruthy();
    expect(badge().querySelector("[data-testid=pioneers-badge-dot]")?.className).toContain("animate-pulse");

    rerender(<PioneersBadge events={roster(["running", "completed", "failed"])} active workspaceKey="ws" onOpen={() => {}} />);
    expect(screen.getByText("1 agent working")).toBeTruthy();
    expect(screen.getByText("1 done")).toBeTruthy();
    expect(screen.getByText("1 failed")).toBeTruthy();
  });

  it("opens on a plain click", () => {
    const onOpen = vi.fn();
    render(<PioneersBadge events={roster(["running"])} active workspaceKey="ws" onOpen={onOpen} />);
    fireEvent.pointerDown(badge(), { clientX: 10, clientY: 10, button: 0 });
    fireEvent.pointerMove(window, { clientX: 11, clientY: 11 });
    fireEvent.pointerUp(window, { clientX: 11, clientY: 11 });
    fireEvent.click(badge());
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("drags, persists the position, and does not open the panel", () => {
    const onOpen = vi.fn();
    const { unmount } = render(<PioneersBadge events={roster(["running"])} active workspaceKey="ws" onOpen={onOpen} />);
    const before = pos();
    drag([500, 500], [450, 400]);
    fireEvent.click(badge());
    expect(onOpen).not.toHaveBeenCalled();
    expect(pos()).toEqual({ right: before.right + 50, bottom: before.bottom + 100 });
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(pos());

    unmount();
    render(<PioneersBadge events={roster(["running"])} active workspaceKey="ws" onOpen={onOpen} />);
    expect(pos()).toEqual({ right: before.right + 50, bottom: before.bottom + 100 });
  });

  it("clamps inside the window and above the composer", () => {
    render(<PioneersBadge events={roster(["running"])} active workspaceKey="ws" onOpen={() => {}} />);
    drag([900, 700], [5000, 5000]);
    expect(pos().right).toBe(8);
    expect(pos().bottom).toBe(112);
    drag([100, 100], [-5000, -5000]);
    expect(pos().right).toBeLessThanOrEqual(1000);
    expect(pos().bottom).toBeLessThanOrEqual(800);
    expect(clampBadgePosition({ right: -50, bottom: 3 }, { width: 1000, height: 800 }, { width: 100, height: 30 }, 112)).toEqual({ right: 8, bottom: 112 });
    expect(clampBadgePosition({ right: 5000, bottom: 5000 }, { width: 1000, height: 800 }, { width: 100, height: 30 }, 112)).toEqual({ right: 892, bottom: 762 });
  });

  it("moves with arrow keys and resets with Home or double-click", () => {
    render(<PioneersBadge events={roster(["running"])} active workspaceKey="ws" onOpen={() => {}} />);
    const start = pos();
    badge().focus();
    fireEvent.keyDown(badge(), { key: "ArrowLeft" });
    expect(pos().right).toBe(start.right + 16);
    fireEvent.keyDown(badge(), { key: "ArrowUp", shiftKey: true });
    expect(pos().bottom).toBe(start.bottom + 64);
    expect(localStorage.getItem(KEY)).not.toBeNull();

    fireEvent.keyDown(badge(), { key: "Home" });
    expect(pos()).toEqual(start);
    expect(localStorage.getItem(KEY)).toBeNull();

    fireEvent.keyDown(badge(), { key: "ArrowLeft" });
    fireEvent.doubleClick(badge());
    expect(pos()).toEqual(start);
  });

  it("survives unavailable localStorage", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    render(<PioneersBadge events={roster(["running"])} active workspaceKey="ws" onOpen={() => {}} />);
    act(() => { fireEvent.keyDown(badge(), { key: "ArrowLeft" }); });
    expect(screen.getByText("1 agent working")).toBeTruthy();
    spy.mockRestore(); set.mockRestore();
  });
});
