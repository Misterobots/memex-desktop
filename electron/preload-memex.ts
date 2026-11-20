/**
 * Injected into the main BrowserWindow renderer (local React app).
 * Exposes window.memex — the full native bridge to the Electron main process.
 */
import { contextBridge, ipcRenderer } from "electron";

/**
 * Collapses "one ipcRenderer.invoke wrapper per method" for namespaces that
 * are pure passthroughs on the main-process side (see ipc-autowire.ts —
 * these are exactly the namespaces wired there with autoWireStore()).
 * `methods` is either an array (exposed name === channel suffix) or a
 * { exposedName: channelSuffix } map for the cases where the renderer-facing
 * name and the channel name differ (e.g. hooks.getAll() calls "hooks:list",
 * not "hooks:getAll" — an existing name predating this helper).
 *
 * Deliberately untyped here (unknown[] / Promise<unknown>) — ipcRenderer.invoke
 * itself is always Promise<any>, so this was never where type safety came
 * from. desktop.ts's MemexBridge interface is and remains the one place the
 * renderer's actual method signatures are declared; this only removes the
 * repetitive `(...args) => ipcRenderer.invoke("ns:x", ...args)` lines.
 */
function bridgeNamespace(
  namespace: string,
  methods: readonly string[] | Readonly<Record<string, string>>,
): Record<string, (...args: unknown[]) => Promise<unknown>> {
  const entries: Array<[string, string]> = Array.isArray(methods)
    ? methods.map((m) => [m, m])
    : Object.entries(methods as Record<string, string>);

  const obj: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const [exposedName, channelSuffix] of entries) {
    obj[exposedName] = (...args: unknown[]) => ipcRenderer.invoke(`${namespace}:${channelSuffix}`, ...args);
  }
  return obj;
}

contextBridge.exposeInMainWorld("memex", {
  isDesktop: true,
  version:   () => ipcRenderer.invoke("app:getVersion"),
  cwd:       () => ipcRenderer.invoke("app:getCwd") as Promise<string>,
  path:      (name: "home" | "userData") => ipcRenderer.invoke("app:getPath", name) as Promise<string>,

  // Identity — who is using this desktop instance
  identity: {
    get: () => ipcRenderer.invoke("identity:get") as Promise<string>,
    set: (uid: string) => ipcRenderer.invoke("identity:set", uid) as Promise<string>,
  },

  api: {
    request: (request: { url: string; method?: string; headers?: Record<string, string>; body?: string }) =>
      ipcRenderer.invoke("api:request", request),
    stream: (
      streamId: string,
      request: { url: string; method?: string; headers?: Record<string, string>; body?: string },
      onEvent: (event: { kind: "response" | "chunk" | "done" | "error"; value?: unknown }) => void,
    ) => {
      const channel = `api:stream:${streamId}`;
      ipcRenderer.on(channel, (_event, payload) => onEvent(payload));
      ipcRenderer.send("api:stream:start", streamId, request);
      return () => {
        ipcRenderer.send("api:stream:abort", streamId);
        ipcRenderer.removeAllListeners(channel);
      };
    },
  },

  harness: {
    status: () => ipcRenderer.invoke("harness:status"),
    setManaged: (enabled: boolean) => ipcRenderer.invoke("harness:setManaged", enabled),
    getEmbedder: () => ipcRenderer.invoke("harness:getEmbedder"),
    setEmbedder: (setting: unknown) => ipcRenderer.invoke("harness:setEmbedder", setting),
    setExternalMcpServers: (servers: unknown) => ipcRenderer.invoke("harness:setExternalMcpServers", servers),
    getExternalMcpStatus: () => ipcRenderer.invoke("harness:getExternalMcpStatus"),
    authorizeWebSocket: (url: string) => ipcRenderer.invoke("harness:authorizeWebSocket", url),
    onStatus: (cb: (status: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: any) => cb(status);
      ipcRenderer.on("harness:changed", listener);
      return () => { ipcRenderer.removeListener("harness:changed", listener); };
    },
  },

  cliBridge: {
    status: () => ipcRenderer.invoke("cliBridge:status"),
    enable: () => ipcRenderer.invoke("cliBridge:enable"),
    disable: () => ipcRenderer.invoke("cliBridge:disable"),
  },
  mobileBridge: {
    status: () => ipcRenderer.invoke("mobileBridge:status"),
    enableAndPair: () => ipcRenderer.invoke("mobileBridge:enableAndPair"),
    disable: () => ipcRenderer.invoke("mobileBridge:disable"),
  },

  // File system
  fs: {
    readFile:     (path: string)                  => ipcRenderer.invoke("fs:readFile", path),
    readFileBase64: (path: string)                => ipcRenderer.invoke("fs:readFileBase64", path),
    stat:         (path: string)                  => ipcRenderer.invoke("fs:stat", path),
    previewWrite: (path: string)                  => ipcRenderer.invoke("fs:previewWrite", path) as Promise<string>,
    writeFile:    (path: string, content: string) => ipcRenderer.invoke("fs:writeFile", path, content),
    readDir:      (path: string)                  => ipcRenderer.invoke("fs:readDir", path),
    mkdir:        (path: string)                  => ipcRenderer.invoke("fs:mkdir", path),
    delete:       (path: string)                  => ipcRenderer.invoke("fs:delete", path),
    rename:       (oldPath: string, newPath: string) => ipcRenderer.invoke("fs:rename", oldPath, newPath),
    copy:         (srcPath: string, destPath: string) => ipcRenderer.invoke("fs:copy", srcPath, destPath),
  },

  // Shell
  shell: {
    exec:         (cmd: string, cwd?: string) => ipcRenderer.invoke("shell:exec", cmd, cwd),
    openExternal: (url: string)               => ipcRenderer.invoke("app:openExternal", url),
  },

  // Dialogs
  dialog: {
    openFolder: () => ipcRenderer.invoke("dialog:openFolder"),
    openFiles: (options?: { title?: string; multiSelections?: boolean; directory?: boolean }) =>
      ipcRenderer.invoke("dialog:openFiles", options),
    saveText: (name: string, content: string, mimeType?: string) =>
      ipcRenderer.invoke("dialog:saveText", name, content, mimeType) as Promise<{ canceled: boolean; path?: string }>,
  },

  cadPrint: {
    getBridgeConfig: () => ipcRenderer.invoke("cadPrint:getBridgeConfig"),
    importBridgeConfig: () => ipcRenderer.invoke("cadPrint:importBridgeConfig"),
  },

  // OpenSCAD render/export -- kept as `unknown` here on purpose, same as
  // every other namespace in this file (this preload layer was never the
  // source of type safety; ipcRenderer.invoke is always Promise<any>
  // regardless of what's annotated locally). The real types now live in
  // src/lib/desktop.ts's MemexBridge.openscad (previously missing entirely —
  // that gap meant window.memex.openscad was untyped renderer-side; fixed).
  openscad: {
    render: (params: unknown) => ipcRenderer.invoke("openscad:render", params),
    export: (params: unknown) => ipcRenderer.invoke("openscad:export", params),
  },

  // PTY terminal
  pty: {
    create:  (id: string, cwd?: string)               => ipcRenderer.invoke("pty:create", id, cwd),
    write:   (id: string, data: string)               => ipcRenderer.invoke("pty:write", id, data),
    resize:  (id: string, cols: number, rows: number) => ipcRenderer.invoke("pty:resize", id, cols, rows),
    kill:    (id: string)                             => ipcRenderer.invoke("pty:kill", id),
    onData:  (id: string, cb: (data: string, sequence?: number) => void) => {
      const ch = `pty:data:${id}`;
      const listener = (_e: Electron.IpcRendererEvent, d: string, sequence?: number) => cb(d, sequence);
      ipcRenderer.on(ch, listener);
      return () => ipcRenderer.removeListener(ch, listener);
    },
    onExit: (id: string, cb: (code: number) => void) => {
      const ch = `pty:exit:${id}`;
      const listener = (_e: Electron.IpcRendererEvent, c: number) => cb(c);
      ipcRenderer.on(ch, listener);
      return () => ipcRenderer.removeListener(ch, listener);
    },
  },

  // Auto-start
  autoStart: {
    get: () => ipcRenderer.invoke("app:getAutoStart"),
    set: (enable: boolean) => ipcRenderer.invoke("app:setAutoStart", enable),
  },

  // Auto-updater
  updater: {
    getStatus: () => ipcRenderer.invoke("update:getStatus"),
    check: () => ipcRenderer.invoke("update:check"),
    onStatus: (cb: (status: {
      state: "checking" | "available" | "downloading" | "ready" | "current" | "error";
      version?: string; percent?: number; message?: string;
    }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: any) => cb(status);
      ipcRenderer.on("update:status", listener);
      return () => { ipcRenderer.removeListener("update:status", listener); };
    },
    install: () => ipcRenderer.invoke("update:install"),
  },

  // Chrome extension browser bridge
  browser: {
    send:              (msg: Record<string, unknown>) => ipcRenderer.invoke("browser:send", msg),
    getExtensionIds:   () => ipcRenderer.invoke("browser:getExtensionIds") as Promise<string[]>,
    setExtensionIds:   (ids: string[]) => ipcRenderer.invoke("browser:setExtensionIds", ids),
    onMessage: (cb: (msg: Record<string, unknown>) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, msg: any) => cb(msg);
      ipcRenderer.on("browser:message", listener);
      return () => { ipcRenderer.removeListener("browser:message", listener); };
    },
  },

  sandbox: {
    status:   () => ipcRenderer.invoke("sandbox:status"),
    setup:    () => ipcRenderer.invoke("sandbox:setup"),
    buildHarness: () => ipcRenderer.invoke("sandbox:buildHarness"),
    start:    () => ipcRenderer.invoke("sandbox:start"),
    stop:     () => ipcRenderer.invoke("sandbox:stop"),
    onProgress: (cb: (line: string) => void) => {
      const h = (_e: unknown, line: string) => cb(line);
      ipcRenderer.on("sandbox:setup-progress", h);
      return () => { ipcRenderer.removeListener("sandbox:setup-progress", h); };
    },
    onStatus: (cb: (s: unknown) => void) => {
      const h = (_e: unknown, s: unknown) => cb(s);
      ipcRenderer.on("sandbox:status-changed", h);
      return () => { ipcRenderer.removeListener("sandbox:status-changed", h); };
    },
  },
  decomp: {
    start:       () => ipcRenderer.invoke("decomp:start"),
    connect:     (listOnly?: boolean) => ipcRenderer.invoke("decomp:connect", listOnly),
    useMemexModel: () => ipcRenderer.invoke("decomp:useMemexModel"),
    status:      () => ipcRenderer.invoke("decomp:status"),
    installAgent: (kind: string) => ipcRenderer.invoke("decomp:installAgent", kind),
    installJob: (id: string) => ipcRenderer.invoke("decomp:installJob", id),
    loginCommand: (kind: string) => ipcRenderer.invoke("decomp:loginCommand", kind),
    open: () => ipcRenderer.invoke("decomp:open"),
    installPage: () => ipcRenderer.invoke("decomp:installPage"),
    setup:       () => ipcRenderer.invoke("decomp:setup"),
    onSetupProgress: (cb: (line: string) => void) => {
      const handler = (_e: unknown, line: string) => cb(line);
      ipcRenderer.on("decomp:setup-progress", handler);
      return () => ipcRenderer.removeListener("decomp:setup-progress", handler);
    },
  },

  browserPane: {
    open:     (url?: string) => ipcRenderer.invoke("browser-pane:open", url),
    navigate: (url: string)  => ipcRenderer.invoke("browser-pane:navigate", url),
    setBounds:(bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke("browser-pane:bounds", bounds),
    hide:     () => ipcRenderer.invoke("browser-pane:hide"),
    back:     () => ipcRenderer.invoke("browser-pane:back"),
    forward:  () => ipcRenderer.invoke("browser-pane:forward"),
    reload:   () => ipcRenderer.invoke("browser-pane:reload"),
    stop:     () => ipcRenderer.invoke("browser-pane:stop"),
    getState: () => ipcRenderer.invoke("browser-pane:getState"),
    onState: (cb: (state: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: any) => cb(state);
      ipcRenderer.on("browser-pane:state", listener);
      return () => { ipcRenderer.removeListener("browser-pane:state", listener); };
    },
  },

  // LSP bridge
  lsp: {
    start:   (ext: string, rootUri: string) =>
      ipcRenderer.invoke("lsp:start", ext, rootUri) as Promise<boolean>,
    request: (lang: string, rootUri: string, method: string, params: unknown) =>
      ipcRenderer.invoke("lsp:request", lang, rootUri, method, params),
    notify:  (lang: string, rootUri: string, method: string, params: unknown) =>
      ipcRenderer.send("lsp:notify", lang, rootUri, method, params),
    onNotification: (cb: (data: { lang: string; method: string; params: unknown }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: any) => cb(data);
      ipcRenderer.on("lsp:notification", listener);
      return () => { ipcRenderer.removeListener("lsp:notification", listener); };
    },
  },

  // Native health loop
  health: {
    check:   () => ipcRenderer.invoke("health:check"),
    getLast: () => ipcRenderer.invoke("health:getLast"),
    onStatus: (cb: (status: {
      agentRuntime: "connected" | "disconnected";
      mempalace:    "connected" | "disconnected";
      ollama:       "connected" | "disconnected";
      checkedAt:    string;
    }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, s: any) => cb(s);
      ipcRenderer.on("health:status", listener);
      return () => { ipcRenderer.removeListener("health:status", listener); };
    },
  },

  // Workspace capability firewall
  workspace: bridgeNamespace("workspace", { getPolicy: "getPolicy", setPolicy: "setPolicy", addRoot: "addRoot", clearSession: "clearSession" }),

  git: {
    summary: (repoPath: string) => ipcRenderer.invoke("git:summary", repoPath),
    changes: (repoPath: string) => ipcRenderer.invoke("git:changes", repoPath),
    fileDiff: (repoPath: string, relativePath: string, untracked?: boolean) => ipcRenderer.invoke("git:file-diff", repoPath, relativePath, untracked),
  },
  worktrees: {
    list:  (repoPath?: string) => ipcRenderer.invoke("worktree:list", repoPath),
    enter: (repoPath: string, baseRef?: string, label?: string) => ipcRenderer.invoke("worktree:enter", repoPath, baseRef, label),
    exit:  (id: string, force?: boolean) => ipcRenderer.invoke("worktree:exit", id, force),
    merge: (id: string) => ipcRenderer.invoke("worktree:merge", id),
  },

  // Runtime configuration profiles
  config: {
    ...bridgeNamespace("config", {
      getAll: "getAll", getActive: "getActive", save: "save", delete: "delete",
      getUrls: "getUrls", getWizardDone: "getWizardDone", setWizardDone: "setWizardDone", requireWizard: "requireWizard",
    }),
    // setActive broadcasts config:changed on the main-process side (see
    // ipc-handlers.ts) — stays hand-written alongside its listener, same as
    // every other invoke+on pairing in this file.
    setActive: (id: string) => ipcRenderer.invoke("config:setActive", id),
    onChange:  (cb: (profile: unknown) => void) => {
      // Remove only this subscriber. removeAllListeners here let any component that
      // unsubscribed (the model picker does on every re-run) silently drop the
      // runtime-URL listener too, so after the managed harness restarted on a new
      // port the window kept calling the old one ("Request target is outside the
      // active runtime profile").
      const listener = (_e: Electron.IpcRendererEvent, p: unknown) => cb(p);
      ipcRenderer.on("config:changed", listener);
      return () => { ipcRenderer.removeListener("config:changed", listener); };
    },
  },

  // Permission prompts
  permissions: {
    request: (opts: { toolName: string; toolInput: Record<string, unknown>; callId: string }) =>
      ipcRenderer.invoke("permission:request", opts) as Promise<{
        approved: boolean; scope: "once" | "session" | "workspace";
      }>,
    check: (opts: { toolName: string }) =>
      ipcRenderer.invoke("permission:check", opts) as Promise<"session" | "workspace" | null>,
    grant: (opts: { toolName: string; scope: "session" | "workspace" }) =>
      ipcRenderer.invoke("permission:grant", opts) as Promise<boolean>,
  },

  // Run and audit data model — start/end stay hand-written (see config.setActive
  // comment above; same reasoning, they trigger hooks on the main-process side).
  runs: {
    start: (opts: unknown) => ipcRenderer.invoke("runs:start", opts),
    end:   (id: string, status: string) => ipcRenderer.invoke("runs:end", id, status),
    ...bridgeNamespace("runs", { addEvent: "addEvent", getRecent: "getRecent", getEvents: "getEvents" }),
  },

  // Artifact store
  artifacts: bridgeNamespace("artifact", { add: "add", forRun: "forRun", forSession: "forSession", recent: "recent" }),

  // Engine registry — which engines this install runs, and what each holds.
  engines: {
    list:   () => ipcRenderer.invoke("engines:list"),
    models: (engineId: string) => ipcRenderer.invoke("engines:models", engineId),
    // Candidates for a lane discovered mid-wizard. Rebuilt as `{ id }` here rather
    // than passed through: the main process reads no other field, and this keeps the
    // bridge from being the one place that could hand it a URL to probe.
    modelsFor: (lane: { id: string }) => ipcRenderer.invoke("engines:modelsFor", { id: lane.id }),
    // D4 capability check. Rebuilt as `{ id, model }` for the same reason as
    // `modelsFor`: main reads nothing else, so the bridge cannot be the place that
    // smuggles a URL into a probe.
    capabilities: (lane: { id: string; model: string }) =>
      ipcRenderer.invoke("engines:capabilities", { id: lane.id, model: lane.model }),
    // Rebuilt field by field, as above: main resolves the address from the stored lane.
    pull: (req: { id: string; model: string; jobId: string }) =>
      ipcRenderer.invoke("engines:pull", { id: req.id, model: req.model, jobId: req.jobId }),
    pickModelFile: () => ipcRenderer.invoke("engines:pickModelFile"),
    importModel: (req: { id: string; token: string; name: string; jobId: string }) =>
      ipcRenderer.invoke("engines:importModel", { id: req.id, token: req.token, name: req.name, jobId: req.jobId }),
    // Registry status: which engines exist and which answer. `refresh` re-probes now.
    status: (refresh?: boolean) => ipcRenderer.invoke("engines:status", { refresh: refresh === true }),
    onStatus: (listener: (snapshot: unknown) => void) => {
      const handler = (_e: unknown, snapshot: unknown) => listener(snapshot);
      ipcRenderer.on("engines:status", handler);
      return () => { ipcRenderer.removeListener("engines:status", handler); };
    },
    onProgress: (listener: (progress: unknown) => void) => {
      const handler = (_e: unknown, progress: unknown) => listener(progress);
      ipcRenderer.on("engines:progress", handler);
      return () => { ipcRenderer.removeListener("engines:progress", handler); };
    },
  },

  // Routing table (D2). Hand-written rather than auto-wired: the channel names are
  // the API (`get`/`set`/`validate`/`runMap`/`runRoutes`), while the store's methods are
  // getRoutingState/saveRouting/getRoutingErrors, and `set` answers with a refusal
  // plus its reasons — a shape no passthrough wrapper should be inferred to have.
  routing: {
    get:       () => ipcRenderer.invoke("routing:get"),
    set:       (next: unknown) => ipcRenderer.invoke("routing:set", next),
    validate:  (next: unknown) => ipcRenderer.invoke("routing:validate", next),
    runMap:    () => ipcRenderer.invoke("routing:runMap") as Promise<Record<string, string>>,
    runRoutes: () => ipcRenderer.invoke("routing:runRoutes"),
    runPlan:   () => ipcRenderer.invoke("routing:runPlan"),
    modelRoutes: (model: string) => ipcRenderer.invoke("routing:modelRoutes", model),
    onChange: (cb: () => void) => {
      const handler = () => cb();
      ipcRenderer.on("routing:changed", handler);
      return () => ipcRenderer.removeListener("routing:changed", handler);
    },
  },

  gpuLanes: {
    list: () => ipcRenderer.invoke("gpuLanes:list"),
    start: (uuid: string, runtimeHost: string) => ipcRenderer.invoke("gpuLanes:start", { uuid, runtimeHost }),
    stop: (uuid: string) => ipcRenderer.invoke("gpuLanes:stop", uuid),
  },

  // The model hosts the runtime itself reports (D5). No arguments — main fetches
  // the active profile's own address, so this cannot be pointed elsewhere.
  runtime: {
    nodes: () => ipcRenderer.invoke("runtime:nodes"),
  },

  // Model providers the runtime supports and which of them this user has connected
  // (D6). `connect` is the only bridge call that carries a secret; it goes to main
  // and no further — nothing on this side of the bridge can read a key back.
  // D7's `setSelection` carries no secret at all: just which ids to offer.
  providers: {
    catalog:    () => ipcRenderer.invoke("providers:catalog"),
    connect:    (provider: string, apiKey: string, label: string) =>
      ipcRenderer.invoke("providers:connect", provider, apiKey, label),
    disconnect: (provider: string) => ipcRenderer.invoke("providers:disconnect", provider),
    setSelection: (provider: string, models: string[]) =>
      ipcRenderer.invoke("providers:selection", provider, models),
  },

  // App-owned provider vault: add a provider, import its live model list, choose
  // models — independent of the active profile's runtime. Keys are write-only here.
  vault: {
    sources: () => ipcRenderer.invoke("vault:sources"),
    list:    () => ipcRenderer.invoke("vault:list"),
    import:  (source: string, apiKey: string, endpoint?: string) =>
      ipcRenderer.invoke("vault:import", source, apiKey, endpoint),
    detect:  (source: string) => ipcRenderer.invoke("vault:detect", source),
    refresh: (source: string) => ipcRenderer.invoke("vault:refresh", source),
    select:  (source: string, models: string[]) => ipcRenderer.invoke("vault:select", source, models),
    remove:  (source: string) => ipcRenderer.invoke("vault:remove", source),
    sync:    () => ipcRenderer.invoke("vault:sync"),
    usage:   () => ipcRenderer.invoke("vault:usage"),
  },

  // Ollama model list
  ollama: {
    listModels:      () => ipcRenderer.invoke("ollama:listModels"),
    contextLength:   (model: string) => ipcRenderer.invoke("ollama:contextLength", model) as Promise<number | null>,
    getLoadedModels: () => ipcRenderer.invoke("ollama:getLoadedModels"),
    unloadModel:     (model?: string) => ipcRenderer.invoke("ollama:unloadModel", model),
    loadModel:       (model: string, baseUrl?: string) => ipcRenderer.invoke("ollama:loadModel", model, baseUrl),
  },

  gauntlet: { ...bridgeNamespace("gauntlet", { create: "create", get: "get", forSession: "forSession", patch: "patch", accept: "accept" }), resume: (id: string, clarification: string) => ipcRenderer.invoke("gauntlet:resume", id, clarification) },

  skillRepo: {
    list: (repo: string) => ipcRenderer.invoke("skillRepo:list", repo),
    fetch: (repo: string, sha: string, dir: string) => ipcRenderer.invoke("skillRepo:fetch", repo, sha, dir),
    install: (payload: unknown) => ipcRenderer.invoke("skillRepo:install", payload),
  },

  skills: {
    isApproved: (context: unknown) => ipcRenderer.invoke("skills:isApproved", context),
    listApprovals: () => ipcRenderer.invoke("skills:listApprovals"),
    grant: (context: unknown) => ipcRenderer.invoke("skills:grant", context),
    revoke: (context: unknown) => ipcRenderer.invoke("skills:revoke", context),
    scan: (context: unknown) => ipcRenderer.invoke("skills:scan", context),
  },

  bundles: {
    approveSkills: (skillsRoot: string) => ipcRenderer.invoke("bundles:approveSkills", skillsRoot),
    skillsApproved: (skillsRoot: string) => ipcRenderer.invoke("bundles:skillsApproved", skillsRoot),
  },

  deck: {
    list: () => ipcRenderer.invoke("deck:list"),
    save: (build: unknown) => ipcRenderer.invoke("deck:save", build),
    remove: (id: string) => ipcRenderer.invoke("deck:remove", id),
  },

  discovery: {
    scanLan: () => ipcRenderer.invoke("discovery:scanLan"),
  },

  localLlm: {
    inspect: () => ipcRenderer.invoke("localLlm:inspect"),
    pullModel: (ollamaUrl: string, model: string) => ipcRenderer.invoke("localLlm:pullModel", ollamaUrl, model),
    activate: (config: unknown) => ipcRenderer.invoke("localLlm:activate", config),
    openOllamaDownload: () => ipcRenderer.invoke("localLlm:openOllamaDownload"),
  },

  devTools: {
    inspectUnreal: () => ipcRenderer.invoke("devTools:inspectUnreal"),
    configureUnreal: (root: string) => ipcRenderer.invoke("devTools:configureUnreal", root),
    openUnrealInstall: () => ipcRenderer.invoke("devTools:openUnrealInstall"),
  },

  // Global keyboard shortcuts
  shortcuts: {
    get: () => ipcRenderer.invoke("shortcuts:get"),
    set: (sc: unknown) => ipcRenderer.invoke("shortcuts:set", sc),
  },

  // Eval bench
  evals: bridgeNamespace("eval", {
    getCases: "getCases", saveCase: "saveCase", deleteCase: "deleteCase",
    getResults: "getResults", startResult: "startResult", updateResult: "updateResult",
  }),

  // setApproval intentionally not exposed — see ipc-autowire.ts's comment on
  // the matching main-process registration for why.
  hooks: bridgeNamespace("hooks", { getAll: "list", save: "save", delete: "delete" }),

  // Pioneers pop-out window: the main window pushes snapshots, the pop-out reads them.
  pioneers: {
    popOut: (snapshot: unknown) => ipcRenderer.invoke("pioneers:popout", snapshot),
    update: (snapshot: unknown) => ipcRenderer.send("pioneers:update", snapshot),
    getSnapshot: () => ipcRenderer.invoke("pioneers:getSnapshot"),
    isOpen: () => ipcRenderer.invoke("pioneers:isOpen") as Promise<boolean>,
    close: () => ipcRenderer.invoke("pioneers:close"),
    onSnapshot: (cb: (snapshot: unknown) => void) => {
      const listener = (_e: unknown, snapshot: unknown) => cb(snapshot);
      ipcRenderer.on("pioneers:snapshot", listener);
      return () => { ipcRenderer.removeListener("pioneers:snapshot", listener); };
    },
  },

  // Quick submit / open path relays (set by the React app)
  onQuickSubmit: (cb: (text: string) => void) => { (window as any).__memexQuickSubmit = cb; },
  onOpenPath:    (cb: (path: string) => void) => { (window as any).__memexOpenPath    = cb; },
});
