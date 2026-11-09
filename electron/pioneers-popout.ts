/**
 * Pioneers pop-out window.
 *
 * The main window owns the run. It pushes snapshots here; this module keeps the
 * latest one and relays it to a single separate native window. The pop-out is a
 * read-only view: closing or focusing it never touches the main window or the
 * run that is streaming there.
 */
import { BrowserWindow, ipcMain } from "electron";
import { join } from "path";

const isDev = process.env.NODE_ENV === "development";
export const POPOUT_HASH = "pioneers-popout";

export interface PioneersSnapshot {
  events: unknown[];
  active: boolean;
  workspaceKey: string;
}

/** Window handle plus the little state the IPC handlers need; injectable for tests. */
export interface PopoutDeps {
  createWindow: () => BrowserWindow;
}

let popout: BrowserWindow | null = null;
let latest: PioneersSnapshot | null = null;

function isValidSnapshot(value: unknown): value is PioneersSnapshot {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return Array.isArray(s.events) && typeof s.active === "boolean" && typeof s.workspaceKey === "string";
}

function defaultCreateWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 560,
    height: 720,
    minWidth: 380,
    minHeight: 320,
    title: "Memex Pioneers",
    backgroundColor: "#0d121b",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload-memex.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  });
  if (isDev) void win.loadURL(`http://localhost:5173/#${POPOUT_HASH}`);
  else void win.loadFile(join(__dirname, "../dist/index.html"), { hash: POPOUT_HASH });
  return win;
}

function send(): void {
  if (!popout || popout.isDestroyed() || !latest) return;
  popout.webContents.send("pioneers:snapshot", latest);
}

/** Open the pop-out, or focus the existing one. Returns whether a new window was created. */
export function openPioneersPopout(snapshot: PioneersSnapshot, deps: PopoutDeps = { createWindow: defaultCreateWindow }): boolean {
  latest = snapshot;
  if (popout && !popout.isDestroyed()) {
    if (popout.isMinimized()) popout.restore();
    popout.focus();
    send();
    return false;
  }
  const win = deps.createWindow();
  popout = win;
  win.on("closed", () => { if (popout === win) popout = null; });
  return true;
}

export function updatePioneersPopout(snapshot: PioneersSnapshot): void {
  latest = snapshot;
  send();
}

export function closePioneersPopout(): void {
  if (popout && !popout.isDestroyed()) popout.close();
  popout = null;
}

export function registerPioneersPopoutIpc(): void {
  ipcMain.handle("pioneers:popout", (_e, snapshot: unknown) => {
    if (!isValidSnapshot(snapshot)) return { opened: false, error: "invalid snapshot" };
    return { opened: openPioneersPopout(snapshot) };
  });
  ipcMain.on("pioneers:update", (_e, snapshot: unknown) => {
    if (isValidSnapshot(snapshot)) updatePioneersPopout(snapshot);
  });
  ipcMain.handle("pioneers:getSnapshot", () => latest);
  ipcMain.handle("pioneers:isOpen", () => Boolean(popout && !popout.isDestroyed()));
  ipcMain.handle("pioneers:close", () => { closePioneersPopout(); });
}

/** Test hook: forget module state between cases. */
export function __resetPioneersPopoutForTests(): void {
  popout = null;
  latest = null;
}
