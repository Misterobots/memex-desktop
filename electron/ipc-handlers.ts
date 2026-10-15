/**
 * IPC handler registrations. NOT all of them, despite the name — health.ts,
 * updater.ts, and windows.ts (shortcuts:get/set, shell:retry) each register
 * their own to co-locate with the state they manage.
 *
 * Two kinds of handler live here, deliberately visible as separate sections:
 *   - Hand-written: a permission check, an event broadcast, or state beyond
 *     a single store (fs:*, shell:exec, pty:*, config:setActive, ...) — that
 *     logic needs to stay readable, not get hidden behind a generic wrapper.
 *   - autoWireStore() calls: pure "namespace:method calls one store method
 *     and returns the result" passthroughs (workspace, hooks, eval,
 *     artifact, most of config and runs) — see ipc-autowire.ts for why the
 *     explicit per-namespace method list there is a safety property, not
 *     boilerplate to trim further.
 */
import {
  app, ipcMain, BrowserWindow, dialog, shell,
} from "electron";
import {
  readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync, unlinkSync,
  rmSync, renameSync, copyFileSync, cpSync,
} from "fs";
import { exec }      from "child_process";
import { promisify } from "util";
import { join, dirname, basename } from "path";
import * as pty      from "node-pty";
import { existingTerminalPid } from "./terminal-session";
import type { ConfigStore }       from "./config-store";
import type { WorkspaceFirewall } from "./workspace-firewall";
import type { LspManager }        from "./lsp-manager";
import type { BrowserBridge }     from "./browser-bridge";
import type { BrowserPane }       from "./browser-pane";
import { setupDecomp } from "./decomp-setup";
import { connectDecompAgents, startDecomp, DECOMP_INSTALL_PAGE } from "./decomp";
import { getCurrentUid, setCurrentUid } from "./identity";
import { gitSummary } from "./git-summary";
import { gitChanges, gitFileDiff } from "./git-review";
import { updateNativeHostManifest }     from "./browser-bridge";
import type { RunStore }               from "./run-store";
import type { EvalStore }              from "./eval-store";
import type { ArtifactStore }          from "./artifact-store";
import type { HooksStore }             from "./hooks-store";
import type { PermissionStore }        from "./permission-store";
import type { WorktreeManager }        from "./worktree-manager";
import type { GauntletHandoffStore }   from "./gauntlet-handoff-store";
import type { HarnessService } from "./harness-service";
import { networkInterfaces, homedir } from "os";
import { fetchSkillFiles, listRepoSkills, type FetchLike } from "./skill-fetch";
import { installSkill, type InstallSource } from "./skill-install";
import { DeckStore } from "./deck-store";
import { HARNESS_PORT, MEMPALACE_PORT, OLLAMA_PORT, lanCandidates, loopbackCandidates, ollamaHosts, probeFirst } from "./service-probe";
import { collectResidentModels, type OllamaPsModel } from "./ollama-residency";
import { discoverEngineModels, engineDescriptors, enginesModelsFor, resolveStoredEngine } from "./engine-registry";
import { importOllamaModel, pullOllamaModel, suggestModelName, type TransferProgress } from "./model-import";
import { createReadStream } from "fs";
import { createHash, randomUUID } from "crypto";
import { Readable } from "stream";
import { enginesCapabilitiesFor, type CapabilityReport } from "./model-capabilities";
import { runRoleMap, validateRouting } from "./routing-config";
import { readRuntimeTopology } from "./runtime-nodes";
import { connectProvider, disconnectProvider, readProviderCatalog, setProviderSelection } from "./provider-keys";
import { fireHooks }                   from "./hooks-runner";
import { runOpenScad, type RenderParams } from "./openscad-runner";
import { autoWireStore }                  from "./ipc-autowire";
import { inspectLocalLlm, normalizeLocalEndpoint } from "./local-llm";
import { discoverUnrealInstalls, validateUnrealRoot } from "./unreal-engine";

const execAsync = promisify(exec);

const LOCAL_CAD_BRIDGE_URL = "http://127.0.0.1:8790";

type CadBridgeImport = {
  envPath: string;
  url: string;
  importedAt: string;
};

function cadBridgeImportPath(): string {
  return join(app.getPath("userData"), "cad-print-bridge.json");
}

function savedCadBridgeImport(): CadBridgeImport | null {
  try {
    const parsed = JSON.parse(readFileSync(cadBridgeImportPath(), "utf-8")) as Partial<CadBridgeImport>;
    if (typeof parsed.envPath !== "string" || typeof parsed.url !== "string" || typeof parsed.importedAt !== "string") return null;
    return { envPath: parsed.envPath, url: parsed.url, importedAt: parsed.importedAt };
  } catch {
    return null;
  }
}

function tokenFromCadBridgeEnv(envPath: string): string {
  try {
    const match = readFileSync(envPath, "utf-8").match(/^\s*CAD_PRINT_BRIDGE_TOKEN\s*=\s*(.+?)\s*$/m);
    return match?.[1]?.trim() ?? "";
  } catch {
    return "";
  }
}

/**
 * Read the Friday Body CAD bridge credential only in Electron's main process.
 * The renderer never receives this value, so the local print workflow does
 * not depend on users copying a secret out of a .env file by hand.
 */
function getLocalCadBridgeToken(): string {
  const explicit = process.env.CAD_PRINT_BRIDGE_TOKEN?.trim();
  if (explicit) return explicit;

  const imported = savedCadBridgeImport()?.envPath;
  const envPath = process.env.MEMEX_CAD_PRINT_BRIDGE_ENV || imported
    || join(process.env.USERPROFILE ?? "", "Documents", "Github", "Friday_Body", "services", "cad_print_bridge", ".env");
  return tokenFromCadBridgeEnv(envPath);
}

export interface IpcContext {
  config:    ConfigStore;
  firewall:  WorkspaceFirewall;
  permissions: PermissionStore;
  worktrees:  WorktreeManager;
  lsp:       LspManager;
  browser:   BrowserBridge;
  browserPane: BrowserPane;
  runs:      RunStore;
  evals:     EvalStore;
  artifacts: ArtifactStore;
  hooks:     HooksStore;
  gauntletHandoffs: GauntletHandoffStore;
  harness?: HarnessService;
  getMain:   () => BrowserWindow | null;
  startHealthLoop: () => void;
}

export function registerAllIpc(ctx: IpcContext): void {
  const { config, firewall, permissions, worktrees, lsp, browser, browserPane, runs, evals, artifacts, hooks, gauntletHandoffs, harness, getMain, startHealthLoop } = ctx;

  // ── Identity ──────────────────────────────────────────────────────────────
  ipcMain.handle("identity:get", () => getCurrentUid());
  ipcMain.handle("identity:set", (_e, uid: string) => {
    setCurrentUid(uid);
    return uid;
  });

  // ── Authenticated backend requests ───────────────────────────────────────
  // file:// renderer fetches do not reliably carry SameSite Authentik cookies.
  // Keep feature API calls in the native process, alongside the health probe
  // that already proves this session is authenticated. Targets are restricted
  // to the active profile so this cannot become an arbitrary network proxy.
  // The sole exception is the CAD/print bridge: it is deliberately a
  // workstation-local service, pinned to loopback port 8790. The renderer may
  // configure its token, but cannot use this path as a general local-network
  // proxy (no other host, port, or path is accepted here).
  type ApiRequest = {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  };
  const isLocalCadPrintBridge = (raw: string): boolean => {
    try {
      const target = new URL(raw);
      const loopback = target.hostname === "127.0.0.1" || target.hostname === "localhost" || target.hostname === "::1";
      const allowedPath = target.pathname === "/health" || target.pathname.startsWith("/cad/") || target.pathname.startsWith("/printer/") || target.pathname.startsWith("/print/");
      return target.protocol === "http:" && loopback && target.port === "8790" && allowedPath;
    } catch { return false; }
  };
  const prepareApiRequest = async (request: ApiRequest) => {
    const urls = config.getUrls();
    const allowed = [urls.agentRuntime, urls.mempalace, urls.ollama]
      .filter(Boolean)
      .some((base) => request.url.startsWith(base)) || isLocalCadPrintBridge(request.url);
    if (!allowed) throw new Error("Request target is outside the active runtime profile");

    const active = config.getActive();
    const headers = new Headers(request.headers);
    headers.set("X-authentik-uid", getCurrentUid());
    headers.set("X-authentik-username", getCurrentUid());
    headers.set("X-desktop-client", "memex-desktop");
    // The local CAD bridge owns a separate workstation-only token.  Source it
    // locally so a pasted UI value cannot be stale or accidentally be an LLM
    // provider key. Never expose the token back across IPC.
    if (isLocalCadPrintBridge(request.url)) {
      const localToken = getLocalCadBridgeToken();
      if (localToken) headers.set("Authorization", `Bearer ${localToken}`);
    } else if (active.providerType === "external" && active.apiKey) {
      headers.set("Authorization", `Bearer ${active.apiKey}`);
    }
    // This credential is launch-only and stays in the Electron main process.
    for (const [name, value] of Object.entries(harness?.headersFor(request.url) ?? {})) headers.set(name, value);

    return { headers, request };
  };

  ipcMain.handle("harness:status", () => harness?.status() ?? { state: "disabled" });
  ipcMain.handle("harness:setManaged", (_e, enabled: boolean) => harness?.setManaged(enabled === true) ?? { state: "disabled" });
  ipcMain.handle("harness:authorizeWebSocket", (_e, url: string) => harness?.authorizeWebSocket(url) ?? null);

  ipcMain.handle("api:request", async (_e, request: ApiRequest) => {
    const prepared = await prepareApiRequest(request);
    const response = await fetch(request.url, {
      method: request.method ?? "GET",
      headers: prepared.headers,
      body: request.body,
      signal: AbortSignal.timeout(30_000),
    });
    return {
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers.entries()),
      body: await response.text(),
    };
  });

  const apiStreams = new Map<string, AbortController>();
  ipcMain.on("api:stream:start", async (event, streamId: string, request: ApiRequest) => {
    const controller = new AbortController();
    apiStreams.set(streamId, controller);
    const send = (kind: "response" | "chunk" | "done" | "error", value?: unknown) =>
      event.sender.send(`api:stream:${streamId}`, { kind, value });
    try {
      const prepared = await prepareApiRequest(request);
      const response = await fetch(request.url, {
        method: request.method ?? "GET",
        headers: prepared.headers,
        body: request.body,
        signal: controller.signal,
      });
      if (!response.ok) {
        // A failed SSE response has no useful stream to consume. Preserve a
        // bounded server detail so the renderer can show the actionable reason
        // instead of only a bare status code.
        const detail = (await response.text()).slice(0, 2_000);
        send("response", { status: response.status, statusText: response.statusText, detail });
        send("done");
        return;
      }
      send("response", { status: response.status, statusText: response.statusText });
      if (!response.body) throw new Error("Runtime returned no response body");
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        send("chunk", value);
      }
      send("done");
    } catch (error: any) {
      if (error?.name !== "AbortError") send("error", error?.message ?? "Stream failed");
    } finally {
      apiStreams.delete(streamId);
    }
  });
  ipcMain.on("api:stream:abort", (_event, streamId: string) => {
    apiStreams.get(streamId)?.abort();
    apiStreams.delete(streamId);
  });

  // ── File system (workspace-gated) ─────────────────────────────────────────
  ipcMain.handle("fs:readFile", async (_e, path: string) => {
    if (!await firewall.checkRead(path, getMain())) throw new Error("Permission denied");
    return readFileSync(path, "utf-8");
  });
  ipcMain.handle("fs:readFileBase64", async (_e, path: string) => {
    if (!await firewall.checkRead(path, getMain())) throw new Error("Permission denied");
    return readFileSync(path).toString("base64");
  });
  ipcMain.handle("fs:stat", async (_e, path: string) => {
    if (!await firewall.checkRead(path, getMain())) throw new Error("Permission denied");
    const stat = statSync(path);
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  });
  ipcMain.handle("fs:previewWrite", async (_e, path: string) => {
    // Returns current file content so the renderer can show a diff before committing.
    // No permission check here — this is a read for preview only, not a write.
    try { return readFileSync(path, "utf-8"); } catch { return ""; }
  });
  ipcMain.handle("fs:writeFile", async (_e, path: string, content: string) => {
    if (!await firewall.checkWrite(path, getMain())) throw new Error("Permission denied");
    writeFileSync(path, content, "utf-8");
  });
  ipcMain.handle("fs:readDir", async (_e, path: string) => {
    if (!await firewall.checkRead(path, getMain())) throw new Error("Permission denied");
    return readdirSync(path).map((name) => {
      const full = join(path, name);
      return { name, path: full, isDir: statSync(full).isDirectory() };
    });
  });
  ipcMain.handle("fs:mkdir", async (_e, path: string) => {
    if (!await firewall.checkMkdir(path, getMain())) throw new Error("Permission denied");
    mkdirSync(path, { recursive: true });
  });
  ipcMain.handle("fs:delete", async (_e, path: string) => {
    if (!await firewall.checkWrite(path, getMain())) throw new Error("Permission denied");
    if (!existsSync(path)) return false;
    const stat = statSync(path);
    if (stat.isDirectory()) {
      rmSync(path, { recursive: true, force: true });
    } else {
      unlinkSync(path);
    }
    return true;
  });
  ipcMain.handle("fs:rename", async (_e, oldPath: string, newPath: string) => {
    if (!await firewall.checkWrite(oldPath, getMain())) throw new Error("Permission denied");
    if (!await firewall.checkWrite(newPath, getMain())) throw new Error("Permission denied");
    renameSync(oldPath, newPath);
    return true;
  });
  ipcMain.handle("fs:copy", async (_e, srcPath: string, destPath: string) => {
    if (!await firewall.checkRead(srcPath, getMain())) throw new Error("Permission denied");
    if (!await firewall.checkWrite(destPath, getMain())) throw new Error("Permission denied");
    const stat = statSync(srcPath);
    if (stat.isDirectory()) {
      cpSync(srcPath, destPath, { recursive: true });
    } else {
      copyFileSync(srcPath, destPath);
    }
    return true;
  });

  // ── Shell (workspace-gated) ───────────────────────────────────────────────
  ipcMain.handle("shell:exec", async (_e, cmd: string, cwd?: string) => {
    if (!await firewall.checkShell(cmd, cwd, getMain())) {
      return { stdout: "", stderr: "Permission denied by workspace firewall", code: 126 };
    }
    try {
      const { stdout, stderr } = await execAsync(cmd, { cwd, timeout: 30000 });
      return { stdout, stderr, code: 0 };
    } catch (err: any) {
      return { stdout: "", stderr: err.message, code: err.code ?? 1 };
    }
  });

  // ── OpenSCAD (workspace-gated) ────────────────────────────────────────────
  // Gated on checkRead(scadPath)/checkWrite(outputPath) rather than
  // checkShell(): this doesn't run a free-form shell string (it spawns the
  // openscad.exe binary directly with an argv array), so the shell-command
  // firewall check doesn't semantically apply. The two real filesystem touch
  // points are the .scad source being read and the export file being
  // written -- gating on those matches how fs:readFile/fs:writeFile already
  // work in this file, and is the check that actually matters here.
  ipcMain.handle("openscad:render", async (_e, params: RenderParams) => {
    if (!await firewall.checkRead(params.scadPath, getMain())) {
      return { ok: false, stdout: "", stderr: "Permission denied by workspace firewall (scadPath)", code: 126, warnings: [], durationMs: 0 };
    }
    if (!await firewall.checkWrite(params.outputPath, getMain())) {
      return { ok: false, stdout: "", stderr: "Permission denied by workspace firewall (outputPath)", code: 126, warnings: [], durationMs: 0 };
    }
    return runOpenScad(params);
  });

  ipcMain.handle("openscad:export", async (_e, params: RenderParams) => {
    if (!await firewall.checkRead(params.scadPath, getMain())) {
      return { ok: false, stdout: "", stderr: "Permission denied by workspace firewall (scadPath)", code: 126, warnings: [], durationMs: 0 };
    }
    if (!await firewall.checkWrite(params.outputPath, getMain())) {
      return { ok: false, stdout: "", stderr: "Permission denied by workspace firewall (outputPath)", code: 126, warnings: [], durationMs: 0 };
    }
    // export is render() with a manufacturable format required -- the
    // renderer is expected to pass format: "stl" | "3mf", but a defensive
    // check here means the IPC boundary itself refuses an accidental "png"
    // rather than silently doing the wrong thing.
    if (params.format !== "stl" && params.format !== "3mf") {
      return { ok: false, stdout: "", stderr: `openscad:export requires format "stl" or "3mf", got "${params.format}"`, code: null, warnings: [], durationMs: 0 };
    }
    return runOpenScad(params);
  });

  // ── PTY (workspace-gated) ─────────────────────────────────────────────────
  const ptyProcesses = new Map<string, pty.IPty>();

  ipcMain.handle("pty:create", async (_e, id: string, cwd?: string) => {
    if (!await firewall.checkPty(cwd, getMain())) throw new Error("Permission denied");
    // A terminal can have a visible host and a retained hidden host while Code
    // switches panels. The main process owns that session identity, so a
    // second renderer mount must reconnect to the existing PTY rather than
    // replace it (and orphan the original process).
    const existingPid = existingTerminalPid(ptyProcesses, id);
    if (existingPid !== undefined) return { pid: existingPid };
    const sh = process.platform === "win32" ? "powershell.exe" : (process.env.SHELL ?? "bash");
    const p  = pty.spawn(sh, [], {
      name: "xterm-color", cols: 120, rows: 36,
      cwd: cwd ?? process.env.HOME ?? process.cwd(),
      env: process.env as Record<string, string>,
    });
    ptyProcesses.set(id, p);
    p.onData((data)         => getMain()?.webContents.send(`pty:data:${id}`, data));
    p.onExit(({ exitCode }) => { getMain()?.webContents.send(`pty:exit:${id}`, exitCode); ptyProcesses.delete(id); });
    return { pid: p.pid };
  });
  ipcMain.handle("pty:write",  (_e, id, data)       => ptyProcesses.get(id)?.write(data));
  ipcMain.handle("pty:resize", (_e, id, cols, rows) => ptyProcesses.get(id)?.resize(cols, rows));
  ipcMain.handle("pty:kill",   (_e, id)             => { ptyProcesses.get(id)?.kill(); ptyProcesses.delete(id); });

  // ── App / dialog ──────────────────────────────────────────────────────────
  ipcMain.handle("dialog:openFolder", async () => {
    const r = await dialog.showOpenDialog({ properties: ["openDirectory"] });
    if (!r.canceled && r.filePaths[0]) {
      firewall.addRoot(r.filePaths[0]);
      return r.filePaths[0];
    }
    return null;
  });
  ipcMain.handle("dialog:openFiles", async (_e, options?: { title?: string; multiSelections?: boolean; directory?: boolean }) => {
    const props: Array<"openFile" | "openDirectory" | "multiSelections"> = [];
    if (options?.directory) {
      props.push("openDirectory");
    } else {
      props.push("openFile");
    }
    if (options?.multiSelections !== false) {
      props.push("multiSelections");
    }
    const r = await dialog.showOpenDialog({
      title: options?.title ?? "Select files to add",
      properties: props,
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle("dialog:saveText", async (_e, name: string, content: string, mimeType = "text/plain") => {
    const safeName = basename(name).replace(/[<>:"/\\|?*\x00-\x1F]/g, "_") || "memex-output.txt";
    const options = {
      defaultPath: safeName,
      filters: mimeType === "text/html" ? [{ name: "HTML", extensions: ["html", "htm"] }] : [{ name: "Text", extensions: ["txt", "md"] }],
    };
    const mainWindow = getMain();
    const r = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
    if (r.canceled || !r.filePath) return { canceled: true };
    writeFileSync(r.filePath, content, "utf-8");
    return { canceled: false, path: r.filePath };
  });
  ipcMain.handle("cadPrint:getBridgeConfig", () => {
    const saved = savedCadBridgeImport();
    const envPath = saved?.envPath || process.env.MEMEX_CAD_PRINT_BRIDGE_ENV
      || join(process.env.USERPROFILE ?? "", "Documents", "Github", "Friday_Body", "services", "cad_print_bridge", ".env");
    return {
      configured: Boolean(tokenFromCadBridgeEnv(envPath)),
      envPath,
      url: saved?.url ?? LOCAL_CAD_BRIDGE_URL,
      importedAt: saved?.importedAt ?? null,
    };
  });
  ipcMain.handle("cadPrint:importBridgeConfig", async () => {
    const choice = await dialog.showOpenDialog({
      title: "Import Friday CAD bridge configuration",
      defaultPath: savedCadBridgeImport()?.envPath,
      properties: ["openFile"],
      filters: [{ name: "Environment file", extensions: ["env"] }, { name: "All files", extensions: ["*"] }],
    });
    if (choice.canceled || !choice.filePaths[0]) return { ok: false, canceled: true };
    const envPath = choice.filePaths[0];
    if (!tokenFromCadBridgeEnv(envPath)) {
      return { ok: false, canceled: false, error: "The selected file does not contain CAD_PRINT_BRIDGE_TOKEN." };
    }
    const record: CadBridgeImport = { envPath, url: LOCAL_CAD_BRIDGE_URL, importedAt: new Date().toISOString() };
    writeFileSync(cadBridgeImportPath(), JSON.stringify(record, null, 2), "utf-8");
    return { ok: true, ...record };
  });
  ipcMain.handle("app:getCwd",       () => process.cwd());
  ipcMain.handle("app:getPath",     (_e, name: "home" | "userData") => app.getPath(name));
  ipcMain.handle("app:getVersion",   () => app.getVersion());
  ipcMain.handle("app:openExternal", (_e, url: string) => shell.openExternal(url));

  // ── Auto-start ────────────────────────────────────────────────────────────
  ipcMain.handle("app:getAutoStart", () =>
    app.getLoginItemSettings({ path: process.execPath }).openAtLogin);
  ipcMain.handle("app:setAutoStart", (_e, enable: boolean) => {
    app.setLoginItemSettings({ openAtLogin: enable, path: process.execPath, args: enable ? ["--startup"] : [] });
    return enable;
  });

  // ── LSP ───────────────────────────────────────────────────────────────────
  ipcMain.handle("lsp:start",   (_e, ext, rootUri) => lsp.start(ext, rootUri));
  ipcMain.handle("lsp:request", (_e, lang, rootUri, method, params) =>
    lsp.request(lang, rootUri, method, params).catch((e: any) => ({ error: e.message })));
  ipcMain.on("lsp:notify",      (_e, lang, rootUri, method, params) =>
    lsp.notify(lang, rootUri, method, params));

  // ── Browser bridge ────────────────────────────────────────────────────────
  ipcMain.handle("browser:send",            (_e, msg) => browser.send(msg));
  ipcMain.handle("browser:getExtensionIds", ()        => config.getAllowedExtensionIds());
  ipcMain.handle("browser:setExtensionIds", (_e, ids: string[]) => {
    config.setAllowedExtensionIds(ids);
    updateNativeHostManifest(config.getAllowedExtensionIds());
  });

  // ── Native browser pane ──────────────────────────────────────────────────
  ipcMain.handle("browser-pane:open",     (_e, url?: string) => browserPane.open(url));
  ipcMain.handle("browser-pane:navigate", (_e, url: string)  => browserPane.navigate(url));
  ipcMain.handle("browser-pane:bounds",   (_e, bounds: Electron.Rectangle) => browserPane.setBounds(bounds));
  ipcMain.handle("browser-pane:hide",     () => browserPane.hide());
  ipcMain.handle("browser-pane:back",     () => browserPane.back());
  ipcMain.handle("browser-pane:forward",  () => browserPane.forward());
  ipcMain.handle("browser-pane:reload",   () => browserPane.reload());
  ipcMain.handle("browser-pane:stop",     () => browserPane.stop());
  ipcMain.handle("browser-pane:getState", () => browserPane.getState());

  // decomp.wtf: a separately installed local app. The renderer only learns the
  // loopback address `decomp url` printed (validated in decomp.ts); the pane
  // itself is the sandboxed browserPane above.
  ipcMain.handle("decomp:start",   () => startDecomp());
  ipcMain.handle("decomp:connect", (_e, listOnly?: boolean) => connectDecompAgents(listOnly === true));
  ipcMain.handle("decomp:setup", () => setupDecomp((line) => getMain()?.webContents.send("decomp:setup-progress", line)));
  ipcMain.handle("decomp:installPage", () => shell.openExternal(DECOMP_INSTALL_PAGE));

  // ── Permissions ───────────────────────────────────────────────────────────
  ipcMain.handle("permission:request", async (_e, opts: {
    toolName: string; toolInput: Record<string, unknown>; callId: string;
  }) => {
    const main = getMain();
    if (!main) return { approved: false, scope: "once" as const };
    const owner = getCurrentUid();
    const workspaceKey = JSON.stringify(firewall.getPolicy().roots.slice().sort());
    const stored = permissions.isApproved(owner, workspaceKey, opts.toolName);
    if (stored) return { approved: true, scope: stored };
    main.show(); main.focus();
    const argsSummary = Object.entries(opts.toolInput).slice(0, 3)
      .map(([k, v]) => `${k}: ${String(v).slice(0, 60)}`).join("\n");
    const { response } = await dialog.showMessageBox(main, {
      type: "question", title: "Tool permission required",
      message: `Allow: ${opts.toolName.replace(/_/g, " ")}`,
      detail: argsSummary
        ? `Arguments:\n${argsSummary}\n\nChoose how to proceed:`
        : "Choose how to proceed:",
      buttons: ["Approve once", "Auto-approve for session", "Auto-approve for workspace", "Deny"],
      defaultId: 0, cancelId: 3, noLink: true,
    });
    const scopes = ["once", "session", "workspace", "deny"] as const;
    const chosen  = scopes[response] ?? "deny";
    if (chosen === "deny") return { approved: false, scope: "once" as const };
    if (chosen === "session" || chosen === "workspace") {
      const persisted = permissions.grant(owner, workspaceKey, opts.toolName, chosen);
      if (!persisted) return { approved: false, scope: "once" as const };
    }
    return { approved: true, scope: chosen };
  });

  // ── Workspace firewall (pure passthrough) ─────────────────────────────────
  autoWireStore("workspace", firewall, ["getPolicy", "setPolicy", "addRoot"]);
  // Aliased on its own — "workspace:clearSession" (preload/desktop.ts's name)
  // differs from the store's actual clearSessionApprovals() method name.
  autoWireStore("workspace", firewall, { clearSession: "clearSessionApprovals" });

  // ── Read-only git summary for the project card ───────────────────────────
  ipcMain.handle("git:summary", async (_e, repoPath: string) => {
    if (typeof repoPath !== "string" || !repoPath) throw new Error("A project folder is required");
    if (!await firewall.checkRead(repoPath, getMain())) throw new Error("Permission denied");
    return gitSummary(repoPath);
  });

  ipcMain.handle("git:changes", async (_e, repoPath: string) => {
    if (typeof repoPath !== "string" || !repoPath) throw new Error("A project folder is required");
    if (!await firewall.checkRead(repoPath, getMain())) throw new Error("Permission denied");
    return gitChanges(repoPath);
  });
  ipcMain.handle("git:file-diff", async (_e, repoPath: string, relativePath: string, untracked?: boolean) => {
    if (typeof repoPath !== "string" || !repoPath) throw new Error("A project folder is required");
    if (!await firewall.checkRead(repoPath, getMain())) throw new Error("Permission denied");
    return gitFileDiff(repoPath, relativePath, untracked === true);
  });

  // ── Git worktree lifecycle ───────────────────────────────────────────────
  ipcMain.handle("worktree:list", (_e, repoPath?: string) => worktrees.list(repoPath));
  ipcMain.handle("worktree:enter", async (_e, repoPath: string, baseRef?: string, label?: string) => {
    if (!await firewall.checkWrite(repoPath, getMain())) throw new Error("Permission denied");
    return worktrees.enter(repoPath, baseRef, label);
  });
  ipcMain.handle("worktree:exit", async (_e, id: string, force?: boolean) => {
    const list = await worktrees.list();
    const record = list.find((item) => item.id === id);
    if (!record || !await firewall.checkWrite(record.repoPath, getMain())) throw new Error("Permission denied");
    return worktrees.exit(id, force === true);
  });
  ipcMain.handle("worktree:merge", async (_e, id: string) => {
    const list = await worktrees.list();
    const record = list.find((item) => item.id === id);
    if (!record || !await firewall.checkWrite(record.repoPath, getMain())) throw new Error("Permission denied");
    return worktrees.merge(id);
  });

  // ── Runtime config profiles ───────────────────────────────────────────────
  // setActive stays hand-written: it broadcasts config:changed and restarts
  // the health loop, neither of which is "call one method, return result".
  // Aliased — existing channel names predate/differ from ConfigStore's
  // actual method names (save/delete vs saveProfile/deleteProfile, etc.).
  autoWireStore("config", config, {
    getAll: "getAll", getActive: "getActive", save: "saveProfile", delete: "deleteProfile",
    getUrls: "getUrls", getWizardDone: "getWizardComplete",
  });
  ipcMain.handle("config:setWizardDone", () => {
    config.setWizardComplete();
    const marker = join(dirname(process.resourcesPath), ".memex-setup-required");
    if (existsSync(marker)) unlinkSync(marker);
  });
  ipcMain.handle("config:requireWizard", () => config.requireWizard());
  ipcMain.handle("config:setActive", (_e, id: string) => {
    const ok = config.setActive(id);
    if (ok) {
      getMain()?.webContents.send("config:changed", config.getActive());
      startHealthLoop();
    }
    return ok;
  });

  // ── Run store ─────────────────────────────────────────────────────────────
  // startRun/endRun stay hand-written — they also fireHooks(). fireHooks()
  // is deliberately not awaited: a hook must never delay the response the
  // renderer is waiting on to proceed with the chat turn.
  // Aliased — existing channel names (getRecent/getEvents) differ from
  // RunStore's actual method names (getRecentRuns/getEventsForRun).
  autoWireStore("runs", runs, { addEvent: "addEvent", getRecent: "getRecentRuns", getEvents: "getEventsForRun" });
  ipcMain.handle("runs:start", (_e, opts) => {
    const run = runs.startRun(opts);
    fireHooks("run:start", { hooks, firewall, getMain });
    return run;
  });
  ipcMain.handle("runs:end", (_e, id, st) => {
    runs.endRun(id, st);
    fireHooks("run:end", { hooks, firewall, getMain });
  });

  // ── Hooks (pure passthrough) ───────────────────────────────────────────────
  // setApproval is intentionally NOT listed — internal-only, called by
  // hooks-runner.ts in the main process. Renderer-reachable would let it
  // self-approve a hook, bypassing the first-fire consent dialog entirely.
  // Aliased — existing channel name is "hooks:list", not "hooks:getAll".
  autoWireStore("hooks", hooks, { list: "getAll", save: "save", delete: "delete" });

  // ── Artifact store (pure passthrough) ─────────────────────────────────────
  // Aliased — existing channel names (add/forRun/forSession/recent) differ
  // from ArtifactStore's actual method names.
  autoWireStore("artifact", artifacts, {
    add: "addArtifact", forRun: "getForRun", forSession: "getForSession", recent: "getRecent",
  });

  // ── Engine registry ───────────────────────────────────────────────────────
  // The desktop owns model routing, so the renderer asks this process which
  // engines the routing table runs and what each one holds. Deliberately
  // descriptor-based: callers name an engine id, never `profile.ollama`, and the
  // ids are the `engines` keys the user wrote in config.json (routing-config.ts).
  ipcMain.handle("engines:list", async () => {
    try {
      return engineDescriptors(config.getRouting().engines);
    } catch {
      return [];
    }
  });

  // An engine that is down answers with an empty list, never an error — the
  // picker must still show whatever the other engine has.
  ipcMain.handle("engines:models", async (_e, engineId: string) => {
    const engine = engineDescriptors(config.getRouting().engines).find((d) => d.id === engineId);
    if (!engine) return [];
    return discoverEngineModels(engine);
  });

  // Adding a model to an Ollama lane. The lane is named by id and its address comes from
  // the stored routing table; a picked file is held here and only a token reaches the
  // renderer, so the renderer cannot ask for an arbitrary path to be uploaded.
  const pickedModelFiles = new Map<string, string>();
  const ollamaLane = (arg: unknown) => {
    const lane = resolveStoredEngine(config.getRouting().engines, arg);
    if (!lane) throw new Error("That engine is not in the routing table");
    if (lane.kind !== "ollama") throw new Error(`${lane.label ?? lane.id} is not an Ollama engine, so models cannot be added to it here`);
    return lane;
  };
  const progressTo = (jobId: unknown) => (p: TransferProgress) => {
    if (typeof jobId === "string") getMain()?.webContents.send("engines:progress", { jobId, ...p });
  };

  ipcMain.handle("engines:pull", async (_e, arg: { id?: string; model?: string; jobId?: string }) => {
    try {
      const lane = ollamaLane(arg);
      await pullOllamaModel(lane.baseUrl, String(arg?.model ?? "").trim(), (url, init) => fetch(url, init), progressTo(arg?.jobId));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Could not pull model" };
    }
  });

  ipcMain.handle("engines:pickModelFile", async () => {
    const main = getMain();
    const options = {
      title: "Import a model",
      properties: ["openFile" as const],
      filters: [
        { name: "GGUF model or Modelfile", extensions: ["gguf", "modelfile"] },
        { name: "All files", extensions: ["*"] },
      ],
    };
    const r = main ? await dialog.showOpenDialog(main, options) : await dialog.showOpenDialog(options);
    const path = r.canceled ? "" : r.filePaths[0];
    if (!path) return null;
    const token = randomUUID();
    pickedModelFiles.set(token, path);
    return {
      token,
      fileName: basename(path),
      kind: /\.(gguf|bin)$/i.test(path) ? "gguf" : "modelfile",
      suggestedName: suggestModelName(path),
    };
  });

  ipcMain.handle("engines:importModel", async (_e, arg: { id?: string; token?: string; name?: string; jobId?: string }) => {
    try {
      const lane = ollamaLane(arg);
      const path = pickedModelFiles.get(String(arg?.token ?? ""));
      if (!path) throw new Error("Choose the file again — that selection has expired");
      const result = await importOllamaModel(
        { baseUrl: lane.baseUrl, name: String(arg?.name ?? "").trim(), path },
        {
          fetchFn: (url, init) => fetch(url, init),
          readText: (p) => readFileSync(p, "utf-8"),
          dirname,
          exists: (p) => existsSync(p),
          hashFile: (p) => new Promise((resolve, reject) => {
            const hash = createHash("sha256");
            createReadStream(p).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
          }),
          openBody: (p) => Readable.toWeb(createReadStream(p)) as unknown as BodyInit,
        },
        progressTo(arg?.jobId),
      );
      pickedModelFiles.delete(String(arg?.token));
      return { ok: true, unsupported: result.unsupported };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Could not import model" };
    }
  });

  // Candidates for a lane the wizard has discovered but not stored yet, so
  // `engines:models` — which resolves against the stored table — would answer empty
  // mid-setup. Id-only by construction: `enginesModelsFor` reads `id` out of the
  // payload and nothing else, and probes the address the *file* holds for that lane,
  // so no renderer-supplied `baseUrl` can be fetched from here. That is the same
  // boundary `prepareApiRequest` enforces above, and the reason this stays a lookup
  // rather than taking a descriptor (plan D3a).
  ipcMain.handle("engines:modelsFor", (_e, arg: unknown) =>
    enginesModelsFor(config.getRouting().engines, arg));

  // D4 — "can this model do the thing I am choosing it for?" Answered here because
  // `/api/show` is a POST to a path the active profile does not name, and renderer
  // fetches are confined to those URLs by `prepareApiRequest` above. Same id-only
  // boundary as `engines:modelsFor`: `enginesCapabilitiesFor` reads `id` and `model`
  // out of the payload and probes the address the *file* holds for that lane.
  //
  // The cache is per-process and keyed `engineId:model`. Without it a picker open is a
  // POST per visible row per render, and a llama.cpp lane answers `/props` for a
  // model-specific question it cannot answer. Only `reported` answers are stored — see
  // the note on `enginesCapabilitiesFor`.
  const capabilityCache = new Map<string, CapabilityReport>();
  ipcMain.handle("engines:capabilities", (_e, arg: unknown) =>
    enginesCapabilitiesFor(config.getRouting().engines, arg, fetch, capabilityCache));

  // ── Routing table (D2) ────────────────────────────────────────────────────
  // The file is hand-editable this round; the wizard (D3) is what will own editing.
  // `get` carries the errors with the table because a table the user cannot trust is
  // the state a picker has to say out loud rather than resolve quietly.
  ipcMain.handle("routing:get", () => config.getRoutingState());
  // Refused writes return the issues and change nothing — see ConfigStore.saveRouting.
  ipcMain.handle("routing:set", (_e, next: unknown) => config.saveRouting(next));
  // Checked against the pure validator only: this channel cannot write.
  ipcMain.handle("routing:validate", (_e, next: unknown) => validateRouting(next));
  // The role map for one run (D1c). Reads the stored table and answers a sparse
  // role->model object; it takes no argument, so the renderer cannot ask main to
  // resolve a routing table that was never saved.
  ipcMain.handle("routing:runMap", () => runRoleMap(config.getRouting()));
  // Runtime-reported node topology (D5). Takes no argument: main reads the active
  // profile's own stored address, so the renderer cannot aim this at a host of its
  // choosing. Read-only and never written to `config.json` — which hosts exist and
  // what they hold is runtime state, not user intent.
  ipcMain.handle("runtime:nodes", () => {
    const agentRuntime = config.getUrls().agentRuntime;
    return readRuntimeTopology(agentRuntime, fetch, harness?.headersFor(agentRuntime) ?? undefined);
  });

  // ── Model providers (D6) ──────────────────────────────────────────────────
  // Same rule as `runtime:nodes`: no caller-supplied address. The runtime URL comes
  // from the active profile and the identity header from the desktop's own uid, so
  // the renderer can neither aim these at a host of its choosing nor act as another
  // user. `connect` is the one channel that carries a secret: it is passed straight
  // to the harness, which stores it encrypted, and nothing here writes it to
  // `config.json` or returns it.
  ipcMain.handle("providers:catalog", () =>
    readProviderCatalog(config.getUrls().agentRuntime, getCurrentUid(), fetch));
  ipcMain.handle("providers:connect", (_e, provider: string, apiKey: string, label: string) =>
    connectProvider(config.getUrls().agentRuntime, getCurrentUid(), provider, apiKey, label, fetch));
  ipcMain.handle("providers:disconnect", (_e, provider: string) =>
    disconnectProvider(config.getUrls().agentRuntime, getCurrentUid(), provider, fetch));
  // D7 — which of a gateway's models this user is offered. Same no-address rule as
  // above, and the array is passed through a guard rather than trusted: this channel
  // can write a preference, and a non-array from a compromised renderer still cannot
  // aim the request anywhere the profile does not already point.
  ipcMain.handle("providers:selection", (_e, provider: string, models: unknown) =>
    setProviderSelection(
      config.getUrls().agentRuntime,
      getCurrentUid(),
      provider,
      Array.isArray(models) ? models as string[] : [],
      fetch,
    ));

  // ── Ollama model list ─────────────────────────────────────────────────────
  // No renderer call site remains — the picker reads `engines:models` now. Left
  // in place (same daemon, same endpoint) until D1a formally absorbs it.
  ipcMain.handle("ollama:listModels", async () => {
    try {
      const urls  = config.getUrls();
      const base  = urls.ollama ?? "http://localhost:11434";
      const res   = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return [];
      const data  = await res.json() as { models?: Array<{ name: string; size: number; modified_at: string; details?: { parameter_size?: string; family?: string } }> };
      return (data.models ?? []).map((m) => ({
        name:          m.name,
        parameterSize: m.details?.parameter_size ?? "",
        family:        m.details?.family ?? "",
        sizeGb:        +(m.size / 1e9).toFixed(1),
        modifiedAt:    m.modified_at,
      }));
    } catch {
      return [];
    }
  });

  // Model context window (max tokens) — read from Ollama /api/show model_info.
  ipcMain.handle("ollama:contextLength", async (_e, model: string) => {
    try {
      const urls = config.getUrls();
      const base = urls.ollama ?? "http://localhost:11434";
      const res  = await fetch(`${base}/api/show`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: model }),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const data = await res.json() as { model_info?: Record<string, unknown> };
      const mi = data.model_info ?? {};
      for (const k of Object.keys(mi)) {
        if (k.endsWith(".context_length") && typeof mi[k] === "number") return mi[k] as number;
      }
      return null;
    } catch {
      return null;
    }
  });

  // ── Ollama loaded models in VRAM ──────────────────────────────────────────
  ipcMain.handle("ollama:getLoadedModels", async () => {
    try {
      const urls = config.getUrls();
      const hosts = ollamaHosts({ active: urls.ollama, profiles: config.getAll(), engines: config.getRouting().engines });
      const reports: Array<{ base: string; models: OllamaPsModel[] }> = [];
      for (const base of hosts) {
        try {
          const res = await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(2500) });
          if (!res.ok) continue;
          const data = await res.json() as { models?: OllamaPsModel[] };
          reports.push({ base, models: data.models ?? [] });
        } catch {}
      }
      return collectResidentModels(reports);
    } catch {
      return [];
    }
  });

  // ── Ollama unload model from VRAM ─────────────────────────────────────────
  ipcMain.handle("ollama:unloadModel", async (_e, model?: string) => {
    const urls = config.getUrls();
    const hosts = ollamaHosts({ active: urls.ollama, profiles: config.getAll(), engines: config.getRouting().engines });
    const unloaded: string[] = [];

    for (const base of hosts) {
      try {
        let targets: string[] = [];
        if (model && model !== "all") {
          targets = [model];
        } else {
          // Discover loaded models on this host to unload them
          const psRes = await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(2500) });
          if (psRes.ok) {
            const data = await psRes.json() as { models?: Array<{ name: string }> };
            targets = (data.models ?? []).map((m) => m.name);
          }
        }

        for (const target of targets) {
          try {
            const res = await fetch(`${base}/api/generate`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model: target, keep_alive: 0 }),
              signal: AbortSignal.timeout(5000),
            });
            if (res.ok) {
              unloaded.push(`${target} (${base})`);
            }
          } catch {}
        }
      } catch {}
    }

    return { ok: true, unloaded };
  });

  // ── Ollama pre-load / warm-up model into VRAM ──────────────────────────────
  ipcMain.handle("ollama:loadModel", async (_e, model: string) => {
    if (!model) return { ok: false, error: "No model specified" };
    const urls = config.getUrls();
    const hosts = ollamaHosts({ active: urls.ollama, profiles: config.getAll(), engines: config.getRouting().engines });

    const cleanModel = model.replace(/^ollama\//, "");

    for (const base of hosts) {
      try {
        const res = await fetch(`${base}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: cleanModel, prompt: "" }),
          signal: AbortSignal.timeout(60000),
        });
        if (res.ok) {
          const data = await res.json() as { done_reason?: string };
          return { ok: true, host: base, doneReason: data.done_reason };
        }
      } catch {}
    }
    return { ok: false, error: "Failed to load model on available Ollama hosts" };
  });

  // Gauntlet packets are intentionally local and append-only. This keeps the
  // goal/bar/effort policy available even if the hosted coordinator changes.
  autoWireStore("gauntlet", gauntletHandoffs, { create: "create", get: "get", forSession: "forSession", patch: "patch", accept: "accept" });
  ipcMain.handle("gauntlet:resume", (_event, id: string, clarification: string) => gauntletHandoffs.resume(id, clarification));

  // ── Local LLM setup ──────────────────────────────────────────────────────
  // The real probes for engine discovery: `engine-discovery.ts` stays free of `fs`,
  // so the filesystem and environment are handed to it here, where the rest of the
  // machine's capabilities are already wired up.
  // Real skills from GitHub (Loadout Apply). List first, download only what was chosen,
  // and install behind ONE firewall question per skill folder; see skill-fetch.ts and
  // skill-install.ts for the bounds and the path rules.
  ipcMain.handle("skillRepo:list", (_e, repo: string) => listRepoSkills(String(repo), fetch as unknown as FetchLike));
  ipcMain.handle("skillRepo:fetch", (_e, repo: string, sha: string, dir: string) =>
    fetchSkillFiles(String(repo), String(sha), String(dir), fetch as unknown as FetchLike));
  ipcMain.handle("skillRepo:install", (_e, payload: { slug: string; files: Array<{ path: string; content: string }>; source: InstallSource }) =>
    installSkill(
      { skillsRoot: join(homedir(), ".agents", "skills"), slug: String(payload?.slug), files: payload?.files ?? [], source: payload?.source },
      {
        join,
        fs: {
          mkdirp: (dir) => { mkdirSync(dir, { recursive: true }); },
          writeFile: (path, data) => writeFileSync(path, data, "utf-8"),
          exists: (path) => existsSync(path),
        },
        allow: (dir) => firewall.checkMkdir(dir, getMain()),
      },
    ));

  // The deck (MEMEX_DECK_PLAN.md C1): one file per agent build, in userData/deck.
  // Saves go through DeckStore, which validates before writing and refuses ids that
  // could address a path outside the directory.
  const deck = new DeckStore(join(app.getPath("userData"), "deck"), {
    mkdir: (dir) => { mkdirSync(dir, { recursive: true }); },
    readdir: (dir) => readdirSync(dir),
    readFile: (path) => readFileSync(path, "utf-8"),
    writeFile: (path, data) => writeFileSync(path, data, "utf-8"),
    rename: (from, to) => renameSync(from, to),
    unlink: (path) => unlinkSync(path),
    exists: (path) => existsSync(path),
  }, join);
  ipcMain.handle("deck:list", () => deck.list());
  ipcMain.handle("deck:save", (_e, build: unknown) => deck.save(build));
  ipcMain.handle("deck:remove", (_e, id: string) => deck.remove(id));

  // Guided setup's "scan my network": the only place a LAN is swept, and only on request.
  // Each service is looked for on the subnets this computer is actually attached to.
  ipcMain.handle("discovery:scanLan", async () => {
    const interfaces = networkInterfaces();
    const find = (port: number, path: string) =>
      probeFirst({ candidates: [...loopbackCandidates(port), ...lanCandidates(interfaces, port)], path, fetchFn: (url, init) => fetch(url, init) });
    const [harness, ollama, mempalace] = await Promise.all([
      find(HARNESS_PORT, "/api/v1/health/nodes"), find(OLLAMA_PORT, "/api/tags"), find(MEMPALACE_PORT, "/health"),
    ]);
    return { harness, ollama, mempalace };
  });

  ipcMain.handle("localLlm:inspect", () => {
    // Whatever the routing table already names is probed there first: a llama.cpp lane
    // the user wrote by hand must not come back as missing because this app only knew
    // its own defaults ("a configured or probed address", D3 requirement 1).
    const engines = Object.values(config.getRouting().engines ?? {});
    const urlsFor = (kind: string) => engines.filter((engine) => engine?.kind === kind && engine.baseUrl).map((engine) => engine.baseUrl);
    return inspectLocalLlm({
      fileExists: (path) => { try { return existsSync(path); } catch { return false; } },
      env: process.env,
      platform: process.platform,
    }, { ollama: urlsFor("ollama"), llamaCpp: urlsFor("llama.cpp") });
  });
  ipcMain.handle("localLlm:openOllamaDownload", async () => {
    await shell.openExternal("https://ollama.com/download");
  });
  ipcMain.handle("localLlm:pullModel", async (_e, ollamaUrl: string, model: string) => {
    try {
      const base = normalizeLocalEndpoint(ollamaUrl);
      if (!/^[a-zA-Z0-9._:/-]+$/.test(model)) throw new Error("Invalid model name");
      const response = await fetch(`${base}/api/pull`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: model, stream: false }), signal: AbortSignal.timeout(30 * 60_000),
      });
      if (!response.ok) throw new Error((await response.text()).slice(0, 500));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Could not pull model" };
    }
  });
  ipcMain.handle("localLlm:activate", (_e, payload: {
    harnessUrl: string; mempalaceUrl: string; ollamaUrl: string; openWebUiUrl?: string; comfyUiUrl?: string; model: string;
  }) => {
    const profile = config.saveProfile({
      id: "local-llm", name: "Local LLMs", providerType: "internal",
      agentRuntime: normalizeLocalEndpoint(payload.harnessUrl),
      // An empty memory URL is a legitimate answer, not a malformed one: this app has
      // no default memory service to fall back to (see LOCAL_SERVICE_DEFAULTS), and
      // inventing one is how an install ends up pointing at a stranger's machine.
      // Unconfigured stays unconfigured, and `health.ts` reports it as disconnected.
      mempalace: payload.mempalaceUrl?.trim() ? normalizeLocalEndpoint(payload.mempalaceUrl) : "",
      ollama: normalizeLocalEndpoint(payload.ollamaUrl),
      localServices: {
        openWebUi: payload.openWebUiUrl ? normalizeLocalEndpoint(payload.openWebUiUrl) : undefined,
        comfyUi: payload.comfyUiUrl ? normalizeLocalEndpoint(payload.comfyUiUrl) : undefined,
      },
      defaultModel: payload.model,
    });
    config.setActive(profile.id);
    getMain()?.webContents.send("config:changed", profile);
    startHealthLoop();
    return profile;
  });

  // ── Development tool setup ───────────────────────────────────────────────
  ipcMain.handle("devTools:inspectUnreal", () => ({ configured: config.getUnrealEngine(), detected: discoverUnrealInstalls() }));
  ipcMain.handle("devTools:configureUnreal", (_e, root: string) => {
    const install = validateUnrealRoot(root);
    return install ? config.setUnrealEngine(install) : null;
  });
  ipcMain.handle("devTools:openUnrealInstall", async () => {
    await shell.openExternal("https://www.unrealengine.com/download");
  });

  // ── Eval store (pure passthrough) ─────────────────────────────────────────
  autoWireStore("eval", evals, [
    "getCases", "saveCase", "deleteCase", "getResults", "startResult", "updateResult",
  ]);
}
