/**
 * Electron main process — lifecycle composition only.
 * All heavy logic lives in dedicated modules under electron/.
 */
import { app, BrowserWindow, Menu, globalShortcut, safeStorage } from "electron";
import { editMenuTemplate } from "./edit-context-menu";

// Every window (main, popouts, quick entry) gets spelling suggestions and the
// standard edit actions on right-click; Electron provides no menu by default.
app.on("web-contents-created", (_event, contents) => {
  contents.on("context-menu", (_e, params) => {
    const template = editMenuTemplate(params, contents);
    if (template.length) Menu.buildFromTemplate(template).popup();
  });
});
import type { Tray } from "electron";
import { existsSync, readFileSync } from "fs";
import { join, dirname } from "path";

import { ConfigStore }       from "./config-store";
import { WorkspaceFirewall } from "./workspace-firewall";
import { LspManager }        from "./lsp-manager";
import { BrowserBridge, registerNativeHost, setBridgeAllowedIds } from "./browser-bridge";
import { initIdentity }      from "./identity";
import { startHealthLoop, registerHealthIpc } from "./health";
import { setupUpdater, registerUpdaterIpc }   from "./updater";
import {
  createMainWindow, createTray, registerQuickIpc,
  registerShortcuts, registerShortcutIpc, routeFilePath, toggleQuickWindow,
} from "./windows";
import { registerAllIpc } from "./ipc-handlers";
import { RunStore }        from "./run-store";
import { EvalStore }       from "./eval-store";
import { ArtifactStore }   from "./artifact-store";
import { HooksStore }      from "./hooks-store";
import { BrowserPane }     from "./browser-pane";
import { PermissionStore }    from "./permission-store";
import { WorktreeManager }    from "./worktree-manager";
import { GauntletHandoffStore } from "./gauntlet-handoff-store";
import { HarnessService } from "./harness-service";
import { MobileBridge } from "./mobile-bridge";
import { CliBridge } from "./cli-bridge";
import { startEngine, stopEngine } from "./sandbox-setup";
import { applyUserDataOverride } from "./user-data-override";
import { SkillApprovalStore } from "./skill-approval-store";
import { registerPioneersPopoutIpc } from "./pioneers-popout";

// `electron .` does not reliably set NODE_ENV. app.isPackaged is the actual
// distinction that matters for electron-updater: source/dev launches must
// never try to query the production release feed.
const isDev = !app.isPackaged;

// Used only by isolated QA/developer launches. The normal product path never
// sets this variable, so it continues to use Electron's default profile.
applyUserDataOverride(app);

// ---------------------------------------------------------------------------
// Shared singletons — created in whenReady, referenced by all modules
// ---------------------------------------------------------------------------
let mainWindow: BrowserWindow | null = null;
let tray:       Tray          | null = null;
let isQuitting = false;
let config:     ConfigStore;
let firewall:   WorkspaceFirewall;
let runs:       RunStore;
let evals:      EvalStore;
let artifacts:  ArtifactStore;
let hooks:      HooksStore;
let permissions: PermissionStore;
let skillApprovals: SkillApprovalStore;
let worktrees:   WorktreeManager;
let gauntletHandoffs: GauntletHandoffStore;
let harness: HarnessService | null = null;
let mobileBridge: MobileBridge | null = null;
let cliBridge: CliBridge | null = null;
const lsp     = new LspManager(() => mainWindow);
const browser = new BrowserBridge();
const browserPane = new BrowserPane(() => mainWindow);

const getMain = () => mainWindow;
const getTray = () => tray;

// One owner per userData directory: a second process otherwise starts another
// harness and may open Chromium storage without the original session state.
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on("second-instance", (_event, argv) => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  const candidate = argv.length > 1 ? argv[argv.length - 1] : undefined;
  if (candidate && !candidate.startsWith("--") && candidate.includes(".")) routeFilePath(candidate, getMain);
});

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
app.whenReady().then(() => {
  if (!primaryInstance) return;
  const userData = app.getPath("userData");

  initIdentity(userData);
  config   = new ConfigStore(userData);
  // NSIS cannot rely on the unelevated app deleting a marker from Program Files.
  // Remember the marker version in per-user config when setup completes, so this
  // install requires setup once without reopening the wizard on every launch.
  const setupMarker = join(dirname(process.resourcesPath), ".memex-setup-required");
  if (existsSync(setupMarker)) {
    let markerVersion = "legacy";
    try { markerVersion = readFileSync(setupMarker, "utf8").trim() || markerVersion; }
    catch { /* keep the legacy marker identity if its contents are unreadable */ }
    config.requireWizardForMarker(markerVersion);
  }
  firewall = new WorkspaceFirewall(userData);
  runs      = new RunStore(userData);
  evals     = new EvalStore(userData);
  artifacts = new ArtifactStore(userData);
  hooks     = new HooksStore(userData);
  permissions = new PermissionStore(userData);
  skillApprovals = new SkillApprovalStore(userData);
  worktrees   = new WorktreeManager(userData);
  gauntletHandoffs = new GauntletHandoffStore(userData);
  setBridgeAllowedIds(config.getAllowedExtensionIds());

  mainWindow = createMainWindow(config, getTray, () => isQuitting);
  tray       = createTray(getMain, toggleQuickWindow);

  harness = new HarnessService(config, getMain);
  mobileBridge = new MobileBridge(harness, safeStorage, join(userData, "pocketpal-bridge-key.bin"));
  harness.onStatus(() => { void mobileBridge?.syncWithHarness(); });
  // Plan I1: the memex CLI/MCP bridge, with runtime.lock in the harness data folder (MEMEX_DATA_DIR).
  cliBridge = new CliBridge(harness, safeStorage, join(userData, "harness-data"), app.getVersion());
  harness.onStatus(() => { void cliBridge?.syncWithHarness(); });
  // The agent sandbox, when it has been set up: started alongside the app so Code runs
  // have their container engine. Not set up means nothing runs here.
  void startEngine({ root: join(app.getPath("userData"), "sandbox") }).catch(() => undefined);
  const harnessHeaders = (url: string) => harness?.headersFor(url) ?? null;
  const doStartHealthLoop = () => startHealthLoop(config, getMain, harnessHeaders);
  doStartHealthLoop();

  setupUpdater(getMain, getTray, isDev);
  registerUpdaterIpc();
  registerHealthIpc(config, getMain, harnessHeaders);
  registerQuickIpc(getMain);
  registerPioneersPopoutIpc();
  registerShortcuts(config, getMain, toggleQuickWindow);
  registerShortcutIpc(config, getMain, toggleQuickWindow);
  registerNativeHost();
  browser.start((msg) => mainWindow?.webContents.send("browser:message", msg));

  registerAllIpc({ config, firewall, permissions, skillApprovals, worktrees, lsp, browser, browserPane, runs, evals, artifacts, hooks, gauntletHandoffs, harness, mobileBridge, cliBridge, getMain, startHealthLoop: doStartHealthLoop });

  // Managed mode is opt-in. The returned status is surfaced to the renderer;
  // a disabled or unavailable embedded runtime never changes a user's saved
  // external profile.
  void harness.startIfEnabled().finally(doStartHealthLoop);

  app.on("activate", () => {
    if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
    else mainWindow = createMainWindow(config, getTray, () => isQuitting);
  });

  // Hide on --startup arg (auto-start login item)
  if (process.argv.includes("--startup")) mainWindow.hide();
});

// Flips before any window's close event fires as part of a real quit (tray
// "Quit", Cmd+Q, app.quit() from the updater, ...) — see windows.ts's close
// handler, which otherwise intercepts every close identically and just
// re-hides to tray, so "Quit" would silently do nothing.
let finishingQuit = false;
app.on("before-quit", (event) => {
  isQuitting = true;
  // Electron's quit event is synchronous. Hold it only long enough to end a
  // child we own; a second app.quit() below is allowed through.
  if (!finishingQuit && (harness?.isRunning() || mobileBridge?.status().state === "ready" || cliBridge?.status().state === "ready")) {
    event.preventDefault();
    finishingQuit = true;
    void Promise.all([mobileBridge?.stop(false), cliBridge?.stop(false), harness?.stop("Memex is quitting")]).finally(() => app.quit());
  }
});
app.on("will-quit", () => { globalShortcut.unregisterAll(); lsp.stopAll(); browser.stop(); browserPane.dispose(); void stopEngine({ root: join(app.getPath("userData"), "sandbox") }); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

// ---------------------------------------------------------------------------
// File type / open-file routing
// ---------------------------------------------------------------------------
app.on("open-file", (e, path) => {
  e.preventDefault();
  mainWindow?.show(); mainWindow?.focus();
  routeFilePath(path, getMain);
});

if (process.argv.length > 1) {
  const candidate = process.argv[process.argv.length - 1];
  if (!candidate.startsWith("--") && candidate.includes(".")) {
    app.whenReady().then(() => { if (primaryInstance) routeFilePath(candidate, getMain); });
  }
}
