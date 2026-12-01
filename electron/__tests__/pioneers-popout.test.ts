import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (...args: any[]) => any>();
const listeners = new Map<string, (...args: any[]) => any>();

vi.mock("path", () => ({ join: (...parts: string[]) => parts.join("/"), default: { join: (...parts: string[]) => parts.join("/") } }));
vi.mock("electron", () => ({
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: any[]) => any) => handlers.set(channel, fn),
    on: (channel: string, fn: (...args: any[]) => any) => listeners.set(channel, fn),
  },
}));

import {
  __resetPioneersPopoutForTests,
  openPioneersPopout,
  registerPioneersPopoutIpc,
  updatePioneersPopout,
} from "../pioneers-popout";

function fakeWindow() {
  const closedHandlers: Array<() => void> = [];
  const win = {
    destroyed: false,
    minimized: false,
    focus: vi.fn(),
    restore: vi.fn(),
    close: vi.fn(() => { win.destroyed = true; closedHandlers.forEach((h) => h()); }),
    isDestroyed: () => win.destroyed,
    isMinimized: () => win.minimized,
    on: (event: string, cb: () => void) => { if (event === "closed") closedHandlers.push(cb); },
    webContents: { send: vi.fn() },
  };
  return win;
}

const snap = (n: number) => ({ events: [{ content: `e${n}` }], active: true, workspaceKey: "ws" });

describe("Pioneers pop-out", () => {
  beforeEach(() => { __resetPioneersPopoutForTests(); handlers.clear(); listeners.clear(); });

  it("opens one window, then focuses the existing one and pushes the new snapshot", () => {
    const win = fakeWindow();
    const createWindow = vi.fn(() => win as any);
    expect(openPioneersPopout(snap(1), { createWindow })).toBe(true);
    expect(openPioneersPopout(snap(2), { createWindow })).toBe(false);
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalled();
    expect(win.webContents.send).toHaveBeenLastCalledWith("pioneers:snapshot", snap(2));
  });

  it("restores a minimized pop-out when focusing", () => {
    const win = fakeWindow();
    openPioneersPopout(snap(1), { createWindow: () => win as any });
    win.minimized = true;
    openPioneersPopout(snap(1), { createWindow: () => win as any });
    expect(win.restore).toHaveBeenCalled();
  });

  it("streams updates to the open window", () => {
    const win = fakeWindow();
    openPioneersPopout(snap(1), { createWindow: () => win as any });
    updatePioneersPopout(snap(3));
    expect(win.webContents.send).toHaveBeenLastCalledWith("pioneers:snapshot", snap(3));
  });

  it("after the pop-out closes, updates are dropped and a new open creates a fresh window", () => {
    const first = fakeWindow();
    openPioneersPopout(snap(1), { createWindow: () => first as any });
    first.close();
    first.webContents.send.mockClear();
    updatePioneersPopout(snap(2));
    expect(first.webContents.send).not.toHaveBeenCalled();
    const second = fakeWindow();
    const createWindow = vi.fn(() => second as any);
    expect(openPioneersPopout(snap(2), { createWindow })).toBe(true);
    expect(createWindow).toHaveBeenCalledTimes(1);
  });

  it("IPC rejects malformed snapshots and serves the latest valid one", async () => {
    registerPioneersPopoutIpc();
    expect(await handlers.get("pioneers:popout")!({}, { nope: true })).toEqual({ opened: false, error: "invalid snapshot" });
    listeners.get("pioneers:update")!({}, { bad: 1 });
    expect(await handlers.get("pioneers:getSnapshot")!()).toBeNull();
    listeners.get("pioneers:update")!({}, snap(4));
    expect(await handlers.get("pioneers:getSnapshot")!()).toEqual(snap(4));
    expect(await handlers.get("pioneers:isOpen")!()).toBe(false);
  });
});
