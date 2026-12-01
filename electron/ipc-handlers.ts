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
  app, ipcMain, BrowserWindow, dialog, shell, safeStorage,
} from "electron";
import {
  readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, unlinkSync, realpathSync,
  renameSync, promises as fsPromises,
} from "fs";
import { exec, execFile }      from "child_process";
import { promisify } from "util";
import { join, dirname, basename, isAbsolute, relative, resolve, sep } from "path";
import * as pty      from "node-pty";
import { existingTerminalPid, TerminalTranscript } from "./terminal-session";
import type { ConfigStore }       from "./config-store";
import type { WorkspaceFirewall } from "./workspace-firewall";
import type { LspManager }        from "./lsp-manager";
import type { BrowserBridge }     from "./browser-bridge";
import type { BrowserPane }       from "./browser-pane";
import { setupDecomp } from "./decomp-setup";
import { buildHarnessImage, onSandboxStatus, sandboxStatus, setupSandbox, startEngine, stopEngine } from "./sandbox-setup";
import { configureDecompMemexModel, connectDecompAgents, startDecomp, readDecompStatus, installDecompAgent, decompInstallJob, decompLoginCommand, type DecompAgentKind, DECOMP_INSTALL_PAGE } from "./decomp";
import { getCurrentUid, setCurrentUid } from "./identity";
import { gitSummary } from "./git-summary";
import { loadModelOnHost } from "./ollama-load";
import { gitChanges, gitFileDiff } from "./git-review";
import { updateNativeHostManifest }     from "./browser-bridge";
import type { RunStore }               from "./run-store";
import type { EvalStore }              from "./eval-store";
import type { ArtifactStore }          from "./artifact-store";
import type { HooksStore }             from "./hooks-store";
import type { PermissionStore }        from "./permission-store";
import type { WorktreeManager }        from "./worktree-manager";
import type { GauntletHandoffStore }   from "./gauntlet-handoff-store";
import { GauntletWorkItemSync }       from "./gauntlet-work-items";
import type { HarnessService } from "./harness-service";
import type { MobileBridge } from "./mobile-bridge";
import type { CliBridge } from "./cli-bridge";
import { approveBundleSkills, bundleSkillsApproved } from "./bundle-approval";
import { networkInterfaces, homedir } from "os";
import { fetchSkillFiles, listRepoSkills, type FetchLike } from "./skill-fetch";
import { installSkill, type InstallSource } from "./skill-install";
import { routeRuntimeRequestUrl } from "./runtime-request-routing";
import { DeckStore } from "./deck-store";
import { HARNESS_PORT, MEMPALACE_PORT, OLLAMA_PORT, lanCandidates, loopbackCandidates, ollamaHosts, probeFirst } from "./service-probe";
import { collectResidentModels, type OllamaPsModel } from "./ollama-residency";
import { discoverEngineModels, engineDescriptors, enginesModelsFor, resolveStoredEngine } from "./engine-registry";
import { importOllamaModel, pullOllamaModel, suggestModelName, type TransferProgress } from "./model-import";
import { createReadStream } from "fs";
import { createHash, randomUUID } from "crypto";
import { Readable } from "stream";
import { enginesCapabilitiesFor, type CapabilityReport } from "./model-capabilities";
import { resolveRoute, validateRouting } from "./routing-config";
import { EngineMonitor } from "./engine-monitor";
import { planRoleRouting, runtimeEngineHosts, selectedModelRoutes } from "./engine-status";
import { setEngineStatusProvider } from "./health";
import { discoverEngines } from "./engine-discovery";
import { localAddresses } from "./local-addresses";
import { readRuntimeTopology } from "./runtime-nodes";
import { connectProvider, disconnectProvider, readProviderCatalog, setProviderSelection } from "./provider-keys";
import { IMPORT_SOURCES, ProviderVault, detectTool, importModels, importSource, readUsage, syncVaultToRuntime } from "./provider-vault";
import { fireHooks }                   from "./hooks-runner";
import { runOpenScad, type RenderParams } from "./openscad-runner";
import { autoWireStore }                  from "./ipc-autowire";
import { inspectLocalLlm, normalizeLocalEndpoint } from "./local-llm";
import { discoverUnrealInstalls, validateUnrealRoot } from "./unreal-engine";
import type { SkillApprovalContext, SkillApprovalStore } from "./skill-approval-store";
import { scanApprovedLocalSkills } from "./local-skill-scan";
import { ManagedGpuLaneManager } from "./gpu-lanes";
import { installDialog } from "./install-approval";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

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
  skillApprovals: SkillApprovalStore;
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
  mobileBridge?: MobileBridge;
  cliBridge?: CliBridge;
  getMain:   () => BrowserWindow | null;
  startHealthLoop: () => void;
}

export function registerAllIpc(ctx: IpcContext): void {
  const { config, firewall, permissions, skillApprovals, worktrees, lsp, browser, browserPane, runs, evals, artifacts, hooks, gauntletHandoffs, harness, mobileBridge, cliBridge, getMain, startHealthLoop } = ctx;
  const gpuLaneManager = new ManagedGpuLaneManager({
    platform: process.platform,
    run: async (command, args, timeoutMs = 30_000) => {
      const result = await execFileAsync(command, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
      return String(result.stdout ?? "");
    },
    // execFile with an argument array (no shell); output is forwarded as it arrives
    // so `docker pull` layer progress can be shown.
    runStreaming: (command, args, onOutput, timeoutMs = 30 * 60_000) => new Promise<void>((resolveRun, rejectRun) => {
      const child = execFile(command, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (error, _stdout, stderr) => {
        if (error) rejectRun(new Error(String(stderr || error.message).trim().slice(-500) || error.message));
        else resolveRun();
      });
      child.stdout?.on("data", (chunk) => onOutput(String(chunk)));
      child.stderr?.on("data", (chunk) => onOutput(String(chunk)));
    }),
  });

  // Engine registry: re-runs discovery at launch, every minute, and on demand, so engines
  // that appeared, moved ports or went away after setup are noticed. Probes only; no model loads.
  const engineMonitor = new EngineMonitor({
    getRouting: () => config.getRouting(),
    saveRouting: (next) => { const r = config.saveRouting(next); return { ok: r.ok }; },
    profileOllamaUrl: () => config.getUrls().ollama,
    localAddresses: () => localAddresses(),
    listLanes: () => gpuLaneManager.list(),
    discover: () => discoverEngines({}, {
      fileExists: (path) => { try { return existsSync(path); } catch { return false; } },
      env: process.env, platform: process.platform,
    }),
    onChange: (snapshot, routingChanged) => {
      harness?.setEngineHosts(runtimeEngineHosts(snapshot.engines, config.getRouting()));
      getMain()?.webContents.send("engines:status", snapshot);
      if (routingChanged) getMain()?.webContents.send("routing:changed");
    },
  });
  setEngineStatusProvider(async (force) => (force ? await engineMonitor.refresh() : await engineMonitor.ensureFresh(20_000)).engines);
  ipcMain.handle("engines:status", async (_e, arg?: { refresh?: boolean }) =>
    arg?.refresh ? engineMonitor.refresh() : (engineMonitor.snapshot() ?? engineMonitor.refresh()));
  // One plan per run: dangling or unreachable engines fall back to routing.default (when it
  // answers) and say so; a disallowed host is never a fallback. The saved table is not touched.
  const runPlan = async () => {
    const [snapshot, local] = await Promise.all([engineMonitor.ensureFresh(15_000).catch(() => null), localAddresses().catch(() => [] as string[])]);
    return planRoleRouting(config.getRouting(), snapshot?.engines ?? null, local);
  };

  // Lanes the user started before (saved in routing config as managed lanes) whose
  // container was removed outside the app are recreated from their surviving model
  // volume. A lane that was never started has no entry here and is never created.
  void (async () => {
    const engines = config.getRouting().engines;
    const lanes = Object.entries(engines).filter(([, engine]) => engine.managedGpuLane === true && typeof engine.gpuUuid === "string");
    if (lanes.length === 0) return;
    const recovered = await gpuLaneManager.recoverMissing(lanes.map(([, engine]) => engine.gpuUuid!));
    if (recovered.length === 0) return;
    // The recreated container gets a new published port; keep the saved engine addresses in step.
    const current = config.getRoutingState();
    const nextEngines = { ...current.routing.engines };
    for (const lane of recovered) {
      const entry = Object.entries(nextEngines).find(([, engine]) => engine.gpuUuid?.toLowerCase() === lane.gpuUuid.toLowerCase());
      if (!entry || !lane.baseUrl) continue;
      const [id, engine] = entry;
      let runtimeBaseUrl = engine.runtimeBaseUrl;
      try {
        if (runtimeBaseUrl) { const u = new URL(runtimeBaseUrl); u.port = new URL(lane.baseUrl).port; runtimeBaseUrl = u.origin; }
      } catch { /* keep the saved address */ }
      nextEngines[id] = { ...engine, baseUrl: lane.baseUrl, ...(runtimeBaseUrl ? { runtimeBaseUrl } : {}) };
    }
    const saved = config.saveRouting({ ...current.routing, engines: nextEngines });
    if (saved.ok) getMain()?.webContents.send("routing:changed");
    else console.warn(`[gpu-lanes] recreated lanes but could not update saved addresses: ${saved.issues.map((i) => i.message).join("; ")}`);
  })().catch((error) => console.warn(`[gpu-lanes] startup lane recovery failed: ${error instanceof Error ? error.message : String(error)}`))
    // Only after recovery, so the registry sees each lane's final published port.
    .finally(() => { engineMonitor.start(); startHealthLoop(); });

  // Local skill discovery has its own narrow approval. It never changes the
  // general filesystem firewall used by file browsing, writes, or commands.
  const validSkillContext = (raw: SkillApprovalContext): boolean => {
    if (!raw || !["session", "project", "workspace"].includes(raw.scope)) return false;
    if (typeof raw.projectPath !== "string" || !isAbsolute(raw.projectPath)) return false;
    let realProject: string;
    try { realProject = realpathSync(raw.projectPath); } catch { return false; }
    const inside = (candidate: string, root: string) => {
      const rel = relative(resolve(root), resolve(candidate));
      return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
    };
    const realRoots = firewall.getPolicy().roots.flatMap((root) => {
      try { return [realpathSync(root)]; } catch { return []; }
    });
    if (!realRoots.some((root) => inside(realProject, root))) return false;
    if (raw.scope === "session" && (typeof raw.sessionId !== "string" || !raw.sessionId.trim())) return false;
    if (raw.scope === "workspace") {
      if (typeof raw.workspaceRoot !== "string" || !isAbsolute(raw.workspaceRoot)) return false;
      const roots = firewall.getPolicy().roots.map((root) => root.toLowerCase());
      if (!roots.includes(raw.workspaceRoot.toLowerCase())) return false;
      let realWorkspace: string;
      try { realWorkspace = realpathSync(raw.workspaceRoot); } catch { return false; }
      if (!inside(realProject, realWorkspace)) return false;
    }
    return true;
  };
  ipcMain.handle("skills:isApproved", (_e, context: SkillApprovalContext) =>
    validSkillContext(context) && skillApprovals.isApproved(getCurrentUid(), context));
  ipcMain.handle("skills:listApprovals", () => skillApprovals.list(getCurrentUid()));
  ipcMain.handle("skills:grant", (_e, context: SkillApprovalContext) => {
    if (!validSkillContext(context)) throw new Error("Skill approval context is outside configured workspace roots");
    return skillApprovals.grant(getCurrentUid(), context);
  });
  // Plan A5: approve the folder a .memexteam bundle's skills are unpacked into (and nothing else).
  const harnessData = () => join(app.getPath("userData"), "harness-data");
  ipcMain.handle("bundles:approveSkills", (_e, skillsRoot: string) => approveBundleSkills(skillApprovals, getCurrentUid(), harnessData(), skillsRoot));
  ipcMain.handle("bundles:skillsApproved", (_e, skillsRoot: string) => bundleSkillsApproved(skillApprovals, getCurrentUid(), harnessData(), skillsRoot));
  ipcMain.handle("skills:revoke", (_e, context: SkillApprovalContext) => {
    // Revocation only removes a grant, so stale grants remain revocable even if
    // their folder is no longer an active workspace or has been removed.
    if (!context || !["session", "project", "workspace"].includes(context.scope)) throw new Error("Invalid skill approval scope");
    return skillApprovals.revoke(getCurrentUid(), context);
  });
  ipcMain.handle("skills:scan", (_e, context: SkillApprovalContext) => {
    if (!validSkillContext(context)) throw new Error("Skill scan context is outside configured workspace roots");
    return scanApprovedLocalSkills(context, skillApprovals, getCurrentUid(), app.getPath("home"));
  });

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
    const saved = config.getActive();
    const effective = config.getEffectiveActive();
    const routedUrl = routeRuntimeRequestUrl(request.url, [urls.agentRuntime, urls.mempalace, urls.ollama], [
      { savedBase: saved.agentRuntime, effectiveBase: effective.agentRuntime },
      { savedBase: saved.mempalace, effectiveBase: effective.mempalace },
    ]);
    if (!routedUrl && !isLocalCadPrintBridge(request.url)) throw new Error("Request target is outside the active runtime profile");
    const routedRequest = routedUrl ? { ...request, url: routedUrl } : request;

    const active = config.getActive();
    const headers = new Headers(request.headers);
    headers.set("X-authentik-uid", getCurrentUid());
    headers.set("X-authentik-username", getCurrentUid());
    headers.set("X-desktop-client", "memex-desktop");
    // The local CAD bridge owns a separate workstation-only token.  Source it
    // locally so a pasted UI value cannot be stale or accidentally be an LLM
    // provider key. Never expose the token back across IPC.
    if (isLocalCadPrintBridge(routedRequest.url)) {
      const localToken = getLocalCadBridgeToken();
      if (localToken) headers.set("Authorization", `Bearer ${localToken}`);
    } else if (active.providerType === "external" && active.apiKey) {
      headers.set("Authorization", `Bearer ${active.apiKey}`);
    }
    // This credential is launch-only and stays in the Electron main process.
    for (const [name, value] of Object.entries(harness?.headersFor(routedRequest.url) ?? {})) headers.set(name, value);

    return { headers, request: routedRequest };
  };

  ipcMain.handle("harness:status", () => harness?.status() ?? { state: "disabled" });
  ipcMain.handle("harness:setManaged", (_e, enabled: boolean) => harness?.setManaged(enabled === true) ?? { state: "disabled" });
  ipcMain.handle("harness:getEmbedder", () => config.getEmbedder());
  ipcMain.handle("harness:setEmbedder", async (_e, setting: unknown) => {
    const status = await (harness?.setEmbedder(setting) ?? Promise.resolve({ state: "disabled" }));
    return { embedder: config.getEmbedder(), status };
  });
  ipcMain.handle("harness:setExternalMcpServers", (_e, servers: unknown) =>
    harness?.setExternalMcpServers(servers) ?? Promise.reject(new Error("Enable the managed local runtime to connect MCP servers.")));
  ipcMain.handle("harness:getExternalMcpStatus", () =>
    harness?.getExternalMcpStatus() ?? { error: "Managed runtime is unavailable." });
  ipcMain.handle("harness:authorizeWebSocket", (_e, url: string) => harness?.authorizeWebSocket(url) ?? null);
  ipcMain.handle("mobileBridge:status", () => mobileBridge?.status() ?? { state: "disabled", url: null, lastError: null });
  ipcMain.handle("mobileBridge:enableAndPair", () => mobileBridge?.enableAndPair() ?? Promise.reject(new Error("Mobile bridge is unavailable.")));
  const cliOff = { state: "disabled", url: null, lockPath: null, lastError: null };
  ipcMain.handle("cliBridge:status", () => cliBridge?.status() ?? cliOff);
  ipcMain.handle("cliBridge:enable", () => cliBridge?.enable() ?? Promise.reject(new Error("CLI bridge is unavailable.")));
  ipcMain.handle("cliBridge:disable", async () => { await cliBridge?.stop(true); return cliBridge?.status() ?? cliOff; });
  ipcMain.handle("mobileBridge:disable", async () => { await mobileBridge?.stop(true); return mobileBridge?.status() ?? { state: "disabled", url: null, lastError: null }; });

  ipcMain.handle("api:request", async (_e, request: ApiRequest) => {
    const prepared = await prepareApiRequest(request);
    const response = await fetch(prepared.request.url, {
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
      const runtimeStatus = harness?.status();
      const isRuntimeRequest = routeRuntimeRequestUrl(request.url, [config.getUrls().agentRuntime]) !== null;
      if (isRuntimeRequest && runtimeStatus && !["ready", "disabled"].includes(runtimeStatus.state)) {
        throw new Error(`Local Memex runtime is ${runtimeStatus.state}; the request was not submitted. Check runtime startup status before retrying.`);
      }
      const prepared = await prepareApiRequest(request);
      const response = await fetch(prepared.request.url, {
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
    return fsPromises.readFile(path, "utf-8");
  });
  ipcMain.handle("fs:readFileBase64", async (_e, path: string) => {
    if (!await firewall.checkRead(path, getMain())) throw new Error("Permission denied");
    const buf = await fsPromises.readFile(path);
    return buf.toString("base64");
  });
  ipcMain.handle("fs:stat", async (_e, path: string) => {
    if (!await firewall.checkRead(path, getMain())) throw new Error("Permission denied");
    const stat = await fsPromises.stat(path);
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  });
  ipcMain.handle("fs:previewWrite", async (_e, path: string) => {
    // Returns current file content so the renderer can show a diff before committing.
    // No permission check here — this is a read for preview only, not a write.
    try { return await fsPromises.readFile(path, "utf-8"); } catch { return ""; }
  });
  ipcMain.handle("fs:writeFile", async (_e, path: string, content: string) => {
    if (!await firewall.checkWrite(path, getMain())) throw new Error("Permission denied");
    await fsPromises.writeFile(path, content, "utf-8");
  });
  ipcMain.handle("fs:readDir", async (_e, path: string) => {
    if (!await firewall.checkRead(path, getMain())) throw new Error("Permission denied");
    const dirents = await fsPromises.readdir(path, { withFileTypes: true });
    return Promise.all(dirents.map(async (dirent) => {
      const full = join(path, dirent.name);
      let isDir = dirent.isDirectory();
      if (dirent.isSymbolicLink()) {
        try { isDir = (await fsPromises.stat(full)).isDirectory(); } catch { isDir = false; }
      }
      return { name: dirent.name, path: full, isDir };
    }));
  });
  ipcMain.handle("fs:mkdir", async (_e, path: string) => {
    if (!await firewall.checkMkdir(path, getMain())) throw new Error("Permission denied");
    await fsPromises.mkdir(path, { recursive: true });
  });
  ipcMain.handle("fs:delete", async (_e, path: string) => {
    if (!await firewall.checkWrite(path, getMain())) throw new Error("Permission denied");
    if (!existsSync(path)) return false;
    const stat = await fsPromises.stat(path);
    if (stat.isDirectory()) {
      await fsPromises.rm(path, { recursive: true, force: true });
    } else {
      await fsPromises.unlink(path);
    }
    return true;
  });
  ipcMain.handle("fs:rename", async (_e, oldPath: string, newPath: string) => {
    if (!await firewall.checkWrite(oldPath, getMain())) throw new Error("Permission denied");
    if (!await firewall.checkWrite(newPath, getMain())) throw new Error("Permission denied");
    await fsPromises.rename(oldPath, newPath);
    return true;
  });
  ipcMain.handle("fs:copy", async (_e, srcPath: string, destPath: string) => {
    if (!await firewall.checkRead(srcPath, getMain())) throw new Error("Permission denied");
    if (!await firewall.checkWrite(destPath, getMain())) throw new Error("Permission denied");
    const stat = await fsPromises.stat(srcPath);
    if (stat.isDirectory()) {
      await fsPromises.cp(srcPath, destPath, { recursive: true });
    } else {
      await fsPromises.copyFile(srcPath, destPath);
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
  const ptyTranscripts = new Map<string, TerminalTranscript>();

  ipcMain.handle("pty:create", async (_e, id: string, cwd?: string) => {
    if (!await firewall.checkPty(cwd, getMain())) throw new Error("Permission denied");
    // A terminal can have a visible host and a retained hidden host while Code
    // switches panels. The main process owns that session identity, so a
    // second renderer mount must reconnect to the existing PTY rather than
    // replace it (and orphan the original process).
    const existingPid = existingTerminalPid(ptyProcesses, id);
    if (existingPid !== undefined) return { pid: existingPid, reattached: true, ...ptyTranscripts.get(id)!.snapshot() };
    const transcript = new TerminalTranscript();
    ptyTranscripts.set(id, transcript);
    const sh = process.platform === "win32" ? "powershell.exe" : (process.env.SHELL ?? "bash");
    const p  = pty.spawn(sh, [], {
      name: "xterm-color", cols: 120, rows: 36,
      cwd: cwd ?? process.env.HOME ?? process.cwd(),
      env: process.env as Record<string, string>,
    });
    ptyProcesses.set(id, p);
    p.onData((data) => {
      const sequence = transcript.append(data);
      getMain()?.webContents.send(`pty:data:${id}`, data, sequence);
    });
    p.onExit(({ exitCode }) => {
      if (ptyProcesses.get(id) !== p) return;
      getMain()?.webContents.send(`pty:exit:${id}`, exitCode);
      ptyProcesses.delete(id);
      ptyTranscripts.delete(id);
    });
    return { pid: p.pid, reattached: false, ...transcript.snapshot() };
  });
  ipcMain.handle("pty:write",  (_e, id, data)       => ptyProcesses.get(id)?.write(data));
  ipcMain.handle("pty:resize", (_e, id, cols, rows) => ptyProcesses.get(id)?.resize(cols, rows));
  ipcMain.handle("pty:kill",   (_e, id)             => { ptyProcesses.get(id)?.kill(); });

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
  ipcMain.handle("decomp:status", () => readDecompStatus());
  ipcMain.handle("decomp:installAgent", (_e, kind: DecompAgentKind) => installDecompAgent(kind));
  ipcMain.handle("decomp:installJob", (_e, id: string) => decompInstallJob(id));
  ipcMain.handle("decomp:loginCommand", async (_e, kind: DecompAgentKind) => {
    const state = await readDecompStatus();
    if (state.status !== "ok") throw new Error(state.output);
    if (state.runtime === "docker") throw new Error("Open decomp shell to sign in inside Decomp's container.");
    return decompLoginCommand(kind);
  });
  ipcMain.handle("decomp:open", async () => {
    const result = await startDecomp();
    if (result.status !== "ready") return { status: result.status, output: result.status === "error" ? result.message : "Set up Decomp from the Dev → Decomp pane first." };
    await shell.openExternal(result.url);
    return { status: "ok", output: "Decomp opened in your browser." };
  });
  ipcMain.handle("decomp:useMemexModel", async () => {
    const errors = config.getRoutingErrors();
    if (errors.length) return { status: "error", output: `Memex routing needs attention first: ${errors[0]!.message}` };
    const routing = config.getRouting();
    const resolved = resolveRoute(routing, "code");
    if (!resolved.target) return { status: "error", output: "Assign a local model to the Code route in Settings → Routing first." };
    const engine = routing.engines[resolved.target.engine];
    if (!engine || (engine.kind !== "ollama" && engine.kind !== "llama.cpp")) {
      return { status: "error", output: "The Memex Code route must use an Ollama or llama.cpp engine for Decomp's local model option." };
    }
    return configureDecompMemexModel({
      engineKind: engine.kind,
      engineId: resolved.target.engine,
      baseUrl: engine.baseUrl,
      model: resolved.target.model,
    });
  });
  ipcMain.handle("decomp:setup", () => setupDecomp((line) => getMain()?.webContents.send("decomp:setup-progress", line)));

  // ── Agent sandbox (app-owned WSL distro + container engine) ────────────────
  const sandboxPaths = { root: join(app.getPath("userData"), "sandbox") };
  onSandboxStatus((s) => getMain()?.webContents.send("sandbox:status-changed", s));
  ipcMain.handle("sandbox:status", () => sandboxStatus(sandboxPaths));
  ipcMain.handle("sandbox:setup", () => setupSandbox(sandboxPaths, (line) => getMain()?.webContents.send("sandbox:setup-progress", line)));
  // Plan H1 (C1): the pinned Claude Code / Codex image layer, built on demand.
  ipcMain.handle("sandbox:buildHarness", () => buildHarnessImage((line) => getMain()?.webContents.send("sandbox:setup-progress", line)));
  ipcMain.handle("sandbox:start", () => startEngine(sandboxPaths));
  ipcMain.handle("sandbox:stop", () => stopEngine(sandboxPaths));
  ipcMain.handle("decomp:installPage", () => shell.openExternal(DECOMP_INSTALL_PAGE));

  // ── Permissions ───────────────────────────────────────────────────────────
  ipcMain.handle("permission:request", async (_e, opts: {
    toolName: string; toolInput: Record<string, unknown>; callId: string;
  }) => {
    const main = getMain();
    if (!main) return { approved: false, scope: "once" as const };
    // Installing software is reviewed every time, as a form: never a remembered grant,
    // never "auto-approve" (runtime/agents/dev_harness/install_guard.py).
    if (opts.toolName === "install_tool") {
      main.show(); main.focus();
      const { response } = await dialog.showMessageBox(main, installDialog(opts.toolInput));
      return { approved: response === 0, scope: "once" as const };
    }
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

  // The docked approval panel asks first (a remembered grant answers without a prompt),
  // then asks to remember an "always allow" choice. Installs are never remembered.
  ipcMain.handle("permission:check", (_e, opts: { toolName: string }) => {
    if (!opts || typeof opts.toolName !== "string" || opts.toolName === "install_tool") return null;
    const workspaceKey = JSON.stringify(firewall.getPolicy().roots.slice().sort());
    return permissions.isApproved(getCurrentUid(), workspaceKey, opts.toolName) || null;
  });
  ipcMain.handle("permission:grant", (_e, opts: { toolName: string; scope: "session" | "workspace" }) => {
    if (!opts || typeof opts.toolName !== "string" || opts.toolName === "install_tool") return false;
    if (opts.scope !== "session" && opts.scope !== "workspace") return false;
    const workspaceKey = JSON.stringify(firewall.getPolicy().roots.slice().sort());
    return !!permissions.grant(getCurrentUid(), workspaceKey, opts.toolName, opts.scope);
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
    getAll: "getAllPublic", getActive: "getActivePublic", save: "saveProfile", delete: "deleteProfile",
    getUrls: "getUrls", getWizardDone: "getWizardComplete",
  });
  ipcMain.handle("config:setWizardDone", () => {
    config.setWizardComplete();
  });
  ipcMain.handle("config:requireWizard", () => config.requireWizard());
  ipcMain.handle("config:setActive", async (_e, id: string) => {
    const previous = config.getActiveId();
    const ok = config.setActive(id);
    if (ok) {
      getMain()?.webContents.send("config:changed", config.getActivePublic());
      startHealthLoop();
      // Re-selecting the profile already in use changes nothing the runtime reads, so
      // it must not restart (and drop any run in flight).
      if (id !== previous) await harness?.restartForProfile(`the active profile changed from ${previous} to ${id}`);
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
  // Every engine Memex can use: the saved table plus what the monitor found that isn't saved (running GPU
  // lanes, the profile's own Ollama). A model on any of them is listed in the picker, the armory and routing.
  const knownEngines = async () => {
    const saved = engineDescriptors(config.getRouting().engines);
    const snapshot = engineMonitor.snapshot() ?? await engineMonitor.ensureFresh(15_000).catch(() => null);
    const seen = new Set(saved.map((d) => d.id));
    const extra = (snapshot?.engines ?? [])
      .filter((e) => e.allowed && !seen.has(e.id) && e.baseUrl)
      .map((e) => ({ id: e.id, kind: e.kind, baseUrl: e.baseUrl.trim().replace(/\/+$/, ""), label: e.label,
        ...(e.managedGpuLane ? { managedGpuLane: true } : {}) }));
    return [...saved, ...extra];
  };
  ipcMain.handle("engines:list", async () => {
    try {
      return await knownEngines();
    } catch {
      return [];
    }
  });

  // An engine that is down answers with an empty list, never an error — the
  // picker must still show whatever the other engine has.
  ipcMain.handle("engines:models", async (_e, engineId: string) => {
    const engine = (await knownEngines().catch(() => [])).find((d) => d.id === engineId);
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
  ipcMain.handle("routing:set", (_e, next: unknown) => {
    const result = config.saveRouting(next);
    if (result.ok) getMain()?.webContents.send("routing:changed");
    return result;
  });
  // Checked against the pure validator only: this channel cannot write.
  ipcMain.handle("routing:validate", (_e, next: unknown) => validateRouting(next));
  // The role map for one run (D1c). Reads the stored table and answers a sparse
  // role->model object; it takes no argument, so the renderer cannot ask main to
  // resolve a routing table that was never saved.
  ipcMain.handle("routing:runMap", async () => (await runPlan()).roleModels);
  // Lane-aware assignments are read from main-process config; the renderer
  // cannot submit an endpoint to this resolver.
  ipcMain.handle("routing:runRoutes", async () => (await runPlan()).roleRoutes);
  // The same plan in one call, with the visible fallback notices.
  ipcMain.handle("routing:runPlan", () => runPlan());
  // The model picked in the composer, routed to the engine that serves it, for every bindable role. Only
  // engines the monitor found allowed and answering are asked, and the renderer names a model, never an address.
  ipcMain.handle("routing:modelRoutes", async (_e, model: unknown) => {
    const name = typeof model === "string" ? model.trim() : "";
    if (!name) return {};
    const snapshot = await engineMonitor.ensureFresh(15_000).catch(() => null);
    const candidates = (snapshot?.engines ?? []).filter((e) => e.kind === "ollama" && e.allowed && e.reachable);
    const native = !["disabled", "unavailable"].includes(String(harness?.status().state ?? "disabled"));
    for (const engine of candidates) {
      const served = await discoverEngineModels({ id: engine.id, kind: engine.kind, baseUrl: engine.baseUrl, label: engine.label }).catch(() => []);
      if (served.some((m) => m.model === name)) return selectedModelRoutes(config.getRouting(), engine, name, native);
    }
    return {};
  });

  // Managed GPU lanes are separate Ollama containers, created only after the
  // renderer's explicit Start action. Existing Ollama services are never changed.
  ipcMain.handle("gpuLanes:list", async () => gpuLaneManager.list());
  ipcMain.handle("gpuLanes:start", async (_e, arg: { uuid?: string; runtimeHost?: string }) => {
    const uuid = String(arg?.uuid ?? "").trim();
    const runtimeHost = String(arg?.runtimeHost ?? "http://127.0.0.1").trim();
    let runtimeUrl: URL;
    try {
      runtimeUrl = new URL(runtimeHost);
      if (!(["http:", "https:"].includes(runtimeUrl.protocol) && runtimeUrl.hostname
          && !runtimeUrl.username && !runtimeUrl.password && !runtimeUrl.search && !runtimeUrl.hash
          && ["", "/"].includes(runtimeUrl.pathname))) throw new Error("invalid origin");
    } catch {
      return { ok: false, error: "Enter the HTTP(S) host the harness can use to reach this machine, such as http://127.0.0.1 or http://host.docker.internal." };
    }
    const current = config.getRoutingState();
    if (current.errors.length) return { ok: false, error: `Fix routing configuration first: ${current.errors.map((issue) => issue.message).join("; ")}` };
    try {
      const lane = await gpuLaneManager.start(uuid);
      const desktopUrl = new URL(lane.baseUrl!);
      runtimeUrl.port = desktopUrl.port;
      const engine = {
        kind: "ollama" as const,
        label: `${lane.gpuName} · GPU lane`,
        baseUrl: lane.baseUrl!,
        runtimeBaseUrl: runtimeUrl.origin,
        gpuUuid: lane.gpuUuid,
        managedGpuLane: true,
      };
      const next = {
        ...current.routing,
        engines: { ...current.routing.engines, [lane.engineId]: engine },
        routing: current.routing.routing,
      };
      const saved = config.saveRouting(next);
      if (!saved.ok) return { ok: false, error: saved.issues.map((issue) => issue.message).join("; ") };
      getMain()?.webContents.send("routing:changed");
      return { ok: true, lane: { ...lane, runtimeBaseUrl: runtimeUrl.origin } };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Could not start the GPU-pinned Ollama lane" };
    }
  });
  ipcMain.handle("gpuLanes:stop", async (_e, uuid: string) => {
    try {
      await gpuLaneManager.stop(String(uuid ?? ""));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Could not stop the GPU lane" };
    }
  });
  // Runtime-reported node topology (D5). Takes no argument: main reads the active
  // profile's own stored address, so the renderer cannot aim this at a host of its
  // choosing. Read-only and never written to `config.json` — which hosts exist and
  // what they hold is runtime state, not user intent.
  ipcMain.handle("runtime:nodes", () => {
    const agentRuntime = config.getUrls().agentRuntime;
    // Managed GPU lanes are local Ollama containers the runtime reaches at their
    // runtimeBaseUrl; hand those to the node report so the panel lists them.
    const laneHosts = Object.values(config.getRouting().engines)
      .filter((engine) => engine.managedGpuLane === true)
      .map((engine) => engine.runtimeBaseUrl || engine.baseUrl)
      .filter((url): url is string => typeof url === "string" && url.length > 0);
    return readRuntimeTopology(agentRuntime, fetch, harness?.headersFor(agentRuntime) ?? undefined, laneHosts);
  });

  // ── Model providers (D6) ──────────────────────────────────────────────────
  // Same rule as `runtime:nodes`: no caller-supplied address. The runtime URL comes
  // from the active profile and the identity header from the desktop's own uid, so
  // the renderer can neither aim these at a host of its choosing nor act as another
  // user. `connect` is the one channel that carries a secret: it is passed straight
  // to the harness, which stores it encrypted, and nothing here writes it to
  // `config.json` or returns it.
  // The managed harness refuses any request without its per-launch secret, so every
  // call to the runtime below goes through `headersFor`, which returns it only for the
  // harness's own address and nothing for any other host.
  const runtimeFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const extra = harness?.headersFor(String(input)) ?? {};
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(extra)) headers.set(name, value);
    return fetch(input, { ...init, headers });
  }) as typeof fetch;
  // Plan C3: Gauntlet handoff progress lives in runtime work items. Migrate the JSONL once, then
  // mirror every status change. Sends retry and are re-sent at the next start when they still fail.
  const gauntletWorkItems = new GauntletWorkItemSync({
    userData: app.getPath("userData"),
    runtimeUrl: () => config.getUrls().agentRuntime,
    uid: () => getCurrentUid(),
    packets: () => gauntletHandoffs.list(),
    fetchFn: runtimeFetch,
  });
  gauntletHandoffs.onStatusChange((record) => { void gauntletWorkItems.sync(record); });
  void gauntletWorkItems.migrate();
  ipcMain.handle("gauntlet:workItemSync", () => gauntletWorkItems.status());
  ipcMain.handle("providers:catalog", () =>
    readProviderCatalog(config.getUrls().agentRuntime, getCurrentUid(), runtimeFetch));
  ipcMain.handle("providers:connect", (_e, provider: string, apiKey: string, label: string) =>
    connectProvider(config.getUrls().agentRuntime, getCurrentUid(), provider, apiKey, label, runtimeFetch));
  ipcMain.handle("providers:disconnect", (_e, provider: string) =>
    disconnectProvider(config.getUrls().agentRuntime, getCurrentUid(), provider, runtimeFetch));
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
      runtimeFetch,
    ));

  // ── Provider importer (app-owned vault) ───────────────────────────────────
  // Credentials belong to the user, not to a profile: these channels work with the
  // runtime down or stale. The key crosses IPC once (import) and is stored encrypted
  // by main; nothing returns it. Only the provider's own host (or the custom
  // endpoint the user typed) ever receives it, and the runtime gets it only through
  // `vault:sync`, to the profile URL the user already trusts.
  const vault = new ProviderVault(
    {
      read: () => { try { return readFileSync(join(app.getPath("userData"), "provider-vault.json"), "utf-8"); } catch { return null; } },
      write: (text) => writeFileSync(join(app.getPath("userData"), "provider-vault.json"), text, "utf-8"),
    },
    {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain).toString("base64"),
      decrypt: (blob) => safeStorage.decryptString(Buffer.from(blob, "base64")),
    },
  );
  ipcMain.handle("vault:sources", () => IMPORT_SOURCES.map(({ id, label, note, kind }) => ({ id, label, note: note ?? null, kind, needsEndpoint: id === "custom" })));
  // Tools (Claude Code, Codex) are found on this machine and keep their own sign-in:
  // nothing is asked for, stored or read beyond `--version` and Codex's model name.
  ipcMain.handle("vault:detect", async (_e, sourceId: string) => {
    const source = importSource(String(sourceId));
    if (!source || source.kind !== "tool") return { ok: false, detail: "Unknown tool.", models: [] };
    const result = await detectTool(source, {
      version: async (command) => {
        try {
          const { stdout } = await promisify(execFile)(command, ["--version"], { timeout: 8000, windowsHide: true, shell: process.platform === "win32" });
          return String(stdout).trim() || null;
        } catch { return null; }
      },
      readCodexConfig: () => { try { return readFileSync(join(app.getPath("home"), ".codex", "config.toml"), "utf-8"); } catch { return null; } },
    });
    if (result.ok) vault.put(source, "", result.models);
    return result;
  });
  ipcMain.handle("vault:list", () => vault.list());
  // Spend per stored provider, as each provider reports it; never estimated here.
  ipcMain.handle("vault:usage", async () => Promise.all(vault.list().map(async (entry) => {
    const source = importSource(entry.id);
    if (!source) return { id: entry.id, supported: false, detail: "Unknown provider." };
    const key = source.kind === "api" ? vault.keyFor(entry.id) : null;
    if (source.kind === "api" && !key) return { id: entry.id, supported: source.id === "openrouter", detail: "The saved key can no longer be decrypted." };
    return readUsage(source, key ?? "", fetch);
  })));
  ipcMain.handle("vault:import", async (_e, sourceId: string, apiKey: string, endpoint?: string) => {
    const source = importSource(String(sourceId));
    if (!source) return { ok: false, detail: "Unknown provider.", models: [] };
    const result = await importModels(source, String(apiKey ?? ""), endpoint, fetch);
    if (!result.ok) return result;
    const saved = vault.put(source, String(apiKey), result.models, endpoint);
    return saved.ok ? result : { ...result, ok: false, detail: saved.detail };
  });
  ipcMain.handle("vault:refresh", async (_e, sourceId: string) => {
    const source = importSource(String(sourceId));
    const key = source ? vault.keyFor(source.id) : null;
    const entry = vault.list().find((e) => e.id === sourceId);
    if (!source || !key || !entry) return { ok: false, detail: "Nothing stored for that provider.", models: [] };
    const result = await importModels(source, key, entry.baseUrl, fetch);
    if (result.ok) vault.put(source, key, result.models, entry.baseUrl, entry.label);
    return result;
  });
  ipcMain.handle("vault:select", (_e, sourceId: string, models: unknown) =>
    vault.select(String(sourceId), Array.isArray(models) ? models.map(String) : []));
  ipcMain.handle("vault:remove", (_e, sourceId: string) => vault.remove(String(sourceId)));
  ipcMain.handle("vault:sync", () => syncVaultToRuntime(vault, config.getUrls().agentRuntime, getCurrentUid(), runtimeFetch));
  // The vault is the source of truth; a harness that just came up holds only what its
  // own data directory had. Push to it without waiting for the user to touch Settings,
  // then tell the window so the picker re-reads the models it now offers.
  harness?.onReady(() => {
    void syncVaultToRuntime(vault, config.getUrls().agentRuntime, getCurrentUid(), runtimeFetch)
      .then((rows) => {
        // Outcome per provider, never a key: the one trace of this push when the
        // runtime's local-secret gate refuses it before its own request log.
        console.info("[vault] pushed to runtime:", rows.map((r) => `${r.id} ${r.ok ? "ok" : `failed (${r.detail})`}`).join("; ") || "nothing stored");
        BrowserWindow.getAllWindows().forEach((w) => w.webContents.send("vault:synced"));
      })
      .catch((error) => console.warn("[vault] push to runtime failed:", error instanceof Error ? error.message : error));
  });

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
  ipcMain.handle("ollama:loadModel", async (_e, model: string, baseUrl?: string) => {
    if (!model) return { ok: false, error: "No model specified", attempts: [] };
    const urls = config.getUrls();
    const hosts = ollamaHosts({ active: urls.ollama, profiles: config.getAll(), engines: config.getRouting().engines });
    return loadModelOnHost(model, hosts, typeof baseUrl === "string" && baseUrl ? baseUrl : undefined, fetch as never);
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
  ipcMain.handle("localLlm:activate", async (_e, payload: {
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
    getMain()?.webContents.send("config:changed", config.getActivePublic());
    startHealthLoop();
    await harness?.restartForProfile("a profile was saved from setup");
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
