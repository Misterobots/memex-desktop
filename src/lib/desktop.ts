/**
 * Memex Desktop bridge — window.memex exposed by preload-memex.ts.
 * The React app uses this to access native capabilities.
 * Gracefully no-ops when not running in Electron.
 */
import type { RunRecord, RunEvent, EvalCase, EvalResult } from "../types/memex";
import type { AgentBuild } from "./deck-format";
import type { DecompAgentKind, DecompStatus, DecompCommandResult } from "../../electron/decomp";
import type { SkillApprovalContext, SkillApprovalRecord } from "../../electron/skill-approval-store";
// The D2 routing types are re-exported rather than mirrored here, because the
// renderer resolves routes with the main process's own `resolveRoute` from
// electron/routing-config.ts. Two copies of the shape would mean two copies of the
// fallback rules; a pure, Electron-free module is what makes one copy possible.
import type {
  RoutingConfig, RoutingIssue, RoutingResult, RoutingRow, RoutingState, RuneRole, RunStyle,
} from "../../electron/routing-config";
// Re-exported rather than mirrored, same reason as the routing types above: the
// discovery verdict is one shape decided in electron/engine-discovery.ts.
import type { EngineDiscovery } from "../../electron/engine-discovery";
import type { GpuLane } from "../../electron/gpu-lanes";
import type { HealthPush } from "../types/memex";
import type { EngineSnapshot, RolePlan } from "../../electron/engine-status";
import type { CapabilityReport } from "../../electron/model-capabilities";
import type { RuntimeTopology } from "../../electron/runtime-nodes";
import type {
  ConnectResult, ProviderCatalog, ProviderInfo, ProviderModel, SelectionResult,
} from "../../electron/provider-keys";
export type {
  RoutingConfig, RoutingIssue, RoutingResult, RoutingRow, RoutingState, RuneRole, RunStyle, EngineDiscovery,
  CapabilityReport, RuntimeTopology, GpuLane,
  ConnectResult, ProviderCatalog, ProviderInfo, ProviderModel, SelectionResult,
};
export type { RunRecord, RunEvent, EvalCase, EvalResult };

export type PermissionMode = "trusted" | "workspace" | "ask";

export interface ShortcutConfig {
  toggleQuick: string;
  showWindow:  string;
  newChat:     string;
}

export type ArtifactType = "file" | "diff" | "diagram" | "report" | "log" | "image";
export interface ArtifactRecord {
  id:        string;
  runId?:    string;
  sessionId: string;
  type:      ArtifactType;
  name:      string;
  path?:     string;
  content?:  string;
  createdAt: string;
  sizeBytes?: number;
}

export interface WorktreeRecord {
  id: string;
  repoPath: string;
  path: string;
  branch: string;
  baseRef: string;
  createdAt: string;
}

export type HookEvent = "run:start" | "run:end";
export interface Hook {
  id:        string;
  name:      string;
  event:     HookEvent;
  command:   string;
  cwd?:      string;
  enabled:   boolean;
  approved:  boolean;
  createdAt: string;
}

export type DecompStartResult =
  | { status: "ready"; url: string }
  | { status: "missing"; canSetup: boolean }
  | { status: "error"; message: string };

export type DecompSetupResult =
  | { status: "ok" }
  | { status: "restart-required"; message: string }
  | { status: "unsupported"; message: string }
  | { status: "error"; message: string };

export interface BrowserPaneState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

// Mirrors electron/openscad-pure.ts's RenderParams/OpenScadResult (a real
// pre-existing gap: preload-memex.ts exposes `openscad`, but this interface
// never declared it, so window.memex.openscad was renderer-side untyped).
// Local copy, not an import — same convention as every other namespace
// here (Hook, EvalCase, ArtifactRecord, ...), avoiding a renderer-bundle
// import of an electron/ module even though openscad-pure.ts is Node-free.
export type OpenScadFormat = "png" | "stl" | "3mf" | "off";
export interface RenderParams {
  scadPath:    string;
  outputPath:  string;
  part?:       string;
  vars?:       Record<string, string | number | boolean>;
  format:      OpenScadFormat;
  fullRender?: boolean;
  timeoutMs?:  number;
  openscadBin?: string;
}
export interface OpenScadResult {
  ok:         boolean;
  outputPath?: string;
  stdout:     string;
  stderr:     string;
  code:       number | null;
  warnings:   string[];
  geometry?:  {
    boundingBox: { min: [number, number, number]; max: [number, number, number] };
    triangleCount: number;
    vertexCount: number;
    manifold: boolean | null;
  };
  durationMs: number;
}

export interface OllamaModel {
  name:          string;
  parameterSize: string;
  family:        string;
  sizeGb:        number;
  modifiedAt:    string;
}

export interface LoadedOllamaModel {
  name: string;
  model: string;
  sizeGb: number;
  vramGb: number;
  host: string;
  expiresAt?: string;
}

/** Mirrors electron/engine-registry.ts — an inference engine this install runs. */
export interface EngineDescriptor {
  id: string;
  kind: "ollama" | "llama.cpp";
  baseUrl: string;
  label?: string;
  managedGpuLane?: boolean;
  gpuUuid?: string;
}

/** One model as the registry normalises it, for either engine kind. */
export interface EngineModel {
  engineId: string;
  engineKind: EngineDescriptor["kind"];
  engineLabel: string;
  /** The engine's address — which machine holds this model. */
  baseUrl?: string;
  model: string;
  sizeBytes?: number;
  resident?: boolean;
}

export interface ModelTransferProgress {
  jobId: string;
  status: string;
  completed?: number;
  total?: number;
}

export interface PickedModelFile {
  token: string;
  fileName: string;
  kind: "gguf" | "modelfile";
  suggestedName: string;
}

export interface LocalLlmInspection {
  systemRamGb: number;
  gpus: Array<{
    name: string; vramGb: number; memoryUsedGb?: number; utilizationPercent?: number;
    id?: string; index?: number; selectionSupported?: boolean;
  }>;
  ollama: { url: string; reachable: boolean; models: string[] };
  openWebUi: { url: string; reachable: boolean };
  comfyUi: { url: string; reachable: boolean };
  /** Present when memory was found on this machine; absent means "not probed or not there". */
  mempalace?: { url: string; reachable: boolean };
  recommendations: Array<{ model: string; label: string; reason: string }>;
  /** Installed / running / address / evidence per engine kind (electron/engine-discovery.ts). */
  engines: EngineDiscovery[];
}

export interface UnrealEngineInstall {
  root: string;
  version: string;
  editorPath: string;
  commandPath: string;
}

export type GauntletRole = "coordinator" | "builder" | "critic";
export type GauntletPhase = "scope" | "build" | "critic" | "compare" | "repair" | "verify" | "final_review";
export type GauntletHandoffStatus = "ready" | "accepted" | "needs_input" | "completed" | "blocked" | "cancelled";
export interface GauntletHandoff {
  id: string; version: 1; createdAt: string; updatedAt: string; sessionId: string; workspaceKey?: string; runId?: string; parentId?: string;
  role: GauntletRole; phase: GauntletPhase; status: GauntletHandoffStatus;
  goal: string; qualityBar: string;
  effort: { model: string; outputDetail: "low" | "medium" | "high"; reasoningSummary: "auto" | "concise" | "detailed" | "none"; reasoningEffort: "low" | "medium" | "high" };
  owner?: string; acceptedAt?: string; completed: string[]; pending: string[]; deficits: string[]; nextAction: string; clarifications: string[];
}

// Fallback constants used when not running inside Electron (e.g. browser dev).
// In Electron, the active RuntimeProfile's URLs are used instead via config.getUrls().
// This machine only; no address of anyone's network is assumed. Memory has no
// default: it is discovered or entered, and empty means "not configured".
export const AGENT_RUNTIME_DEFAULT = "http://[::1]:8008";
export const MEMPALACE_DEFAULT     = "";

/** @deprecated import from the runtime-urls store instead */
export const AGENT_RUNTIME = AGENT_RUNTIME_DEFAULT;
export const MEMPALACE     = MEMPALACE_DEFAULT;

export type ProviderType = "internal" | "external";

export interface RuntimeProfile {
  id:           string;
  name:         string;
  providerType: ProviderType; // "internal" = trusted LAN host, "external" = 3rd-party API
  agentRuntime: string;
  mempalace:    string;
  ollama?:      string;
  /** Optional llama.cpp (`llama-server`) lane, alongside Ollama rather than
   * instead of it. Superseded by the routing table's `engines` map, which is what
   * the registry reads; kept because a stored profile still carries it and the
   * table is derived from it when a config predates D2 — see
   * electron/routing-config.ts. */
  llamaCpp?:    string;
  /** Last model deliberately selected for this routing profile. */
  defaultModel?: string;
  /** D7 — whether `defaultModel` names a local lane's model or a gateway provider's.
   * Absent means `engine`, which is the pre-D7 state and keeps the routing table's
   * precedence. See the longer note on the same field in electron/config-store.ts. */
  defaultModelSource?: "engine" | "gateway";
  localServices?: { openWebUi?: string; comfyUi?: string };
  apiKey?:      string; // only present when providerType === "external"
  externalMcpServers?: Array<{ id: string; name: string; transport: "stdio" | "streamable-http"; command?: string; args?: string[]; url?: string; enabled: boolean }>;
  readonly?:    boolean;
}

export interface MemexBridge {
  isDesktop: boolean;
  version:   () => Promise<string>;
  cwd:       () => Promise<string>;
  path:      (name: "home" | "userData") => Promise<string>;

  identity: {
    get: () => Promise<string>;
    set: (uid: string) => Promise<string>;
  };

  api: {
    request: (request: { url: string; method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
      status: number;
      statusText: string;
      headers: Record<string, string>;
      body: string;
    }>;
    stream: (
      streamId: string,
      request: { url: string; method?: string; headers?: Record<string, string>; body?: string },
      onEvent: (event: { kind: "response" | "chunk" | "done" | "error"; value?: unknown }) => void,
    ) => () => void;
  };

  /** The main process authorizes a managed harness WebSocket without leaking its secret. */
  harness: {
    status: () => Promise<{ state: string; error?: string; baseUrl?: string | null }>;
    setManaged: (enabled: boolean) => Promise<{ state: string; error?: string; baseUrl?: string | null }>;
    getEmbedder: () => Promise<{ provider: "gemma" | "ollama"; model?: string }>;
    setEmbedder: (setting: { provider: "gemma" | "ollama"; model?: string }) => Promise<{ embedder: { provider: "gemma" | "ollama"; model?: string }; status: { state: string; error?: string } }>;
    setExternalMcpServers: (servers: unknown) => Promise<{ servers: NonNullable<RuntimeProfile["externalMcpServers"]>; status: { state: string; error?: string } }>;
    getExternalMcpStatus: () => Promise<{ servers?: unknown[]; error?: string }>;
    authorizeWebSocket: (url: string) => Promise<string | null>;
    onStatus: (cb: (status: { state: string; error?: string; baseUrl?: string | null }) => void) => () => void;
  };

  /** Plan A5: approve the folder a .memexteam bundle's skills unpack into (skill-approval-store). */
  bundles?: {
    approveSkills: (skillsRoot: string) => Promise<boolean>;
    skillsApproved: (skillsRoot: string) => Promise<boolean>;
  };

  /** The loopback bridge the memex CLI and MCP server use (plan I1). The secret is returned once by enable(). */
  cliBridge?: {
    status: () => Promise<{ state: "disabled" | "waiting-for-harness" | "starting" | "ready" | "failed"; url: string | null; lockPath: string | null; lastError: string | null }>;
    enable: () => Promise<{ status: { state: string; url: string | null; lockPath: string | null; lastError: string | null }; clientSecret?: string }>;
    disable: () => Promise<{ state: string; url: string | null; lockPath: string | null; lastError: string | null }>;
  };

  /** A narrow, paired PocketPal route into the app-managed harness. */
  mobileBridge: {
    status: () => Promise<{ state: "disabled" | "waiting-for-harness" | "starting" | "ready" | "failed"; url: string | null; lastError: string | null }>;
    enableAndPair: () => Promise<{ status: { state: string; url: string | null; lastError: string | null }; pairingSecret?: string }>;
    disable: () => Promise<{ state: string; url: string | null; lastError: string | null }>;
  };

  fs: {
    readFile:     (path: string)                  => Promise<string>;
    readFileBase64: (path: string)                => Promise<string>;
    stat:         (path: string)                  => Promise<{ mtimeMs: number; size: number }>;
    previewWrite: (path: string)                  => Promise<string>;
    writeFile:    (path: string, content: string) => Promise<void>;
    readDir:      (path: string)                  => Promise<Array<{ name: string; path: string; isDir: boolean }>>;
    mkdir:        (path: string)                  => Promise<void>;
    delete:       (path: string)                  => Promise<boolean>;
    rename:       (oldPath: string, newPath: string) => Promise<boolean>;
    copy:         (srcPath: string, destPath: string) => Promise<boolean>;
  };

  shell: {
    exec:         (cmd: string, cwd?: string) => Promise<{ stdout: string; stderr: string; code: number }>;
    openExternal: (url: string) => Promise<void>;
  };

  dialog: {
    openFolder: () => Promise<string | null>;
    openFiles:  (options?: { title?: string; multiSelections?: boolean; directory?: boolean }) => Promise<string[]>;
    saveText: (name: string, content: string, mimeType?: string) => Promise<{ canceled: boolean; path?: string }>;
  };

  cadPrint: {
    getBridgeConfig: () => Promise<{ configured: boolean; envPath: string; url: string; importedAt: string | null }>;
    importBridgeConfig: () => Promise<{ ok: boolean; canceled: boolean; error?: string; envPath?: string; url?: string; importedAt?: string }>;
  };

  pty: {
    create:  (id: string, cwd?: string)               => Promise<{ pid: number; reattached?: boolean; replay?: string; sequence?: number }>;
    write:   (id: string, data: string)               => Promise<void>;
    resize:  (id: string, cols: number, rows: number) => Promise<void>;
    kill:    (id: string)                             => Promise<void>;
    onData:  (id: string, cb: (d: string, sequence?: number) => void) => () => void;
    onExit:  (id: string, cb: (c: number)  => void)  => () => void;
  };

  autoStart: {
    get: () => Promise<boolean>;
    set: (enable: boolean) => Promise<boolean>;
  };

  updater: {
    getStatus: () => Promise<{
      state: "checking"|"available"|"downloading"|"ready"|"current"|"error";
      version?: string; percent?: number; message?: string;
    }>;
    check: () => Promise<{
      state: "checking"|"available"|"downloading"|"ready"|"current"|"error";
      version?: string; percent?: number; message?: string;
    }>;
    onStatus: (cb: (s: {
      state: "checking"|"available"|"downloading"|"ready"|"current"|"error";
      version?: string; percent?: number; message?: string;
    }) => void) => () => void;
    install: () => Promise<boolean>;
  };

  browser: {
    send:            (msg: Record<string, unknown>) => Promise<void>;
    getExtensionIds: () => Promise<string[]>;
    setExtensionIds: (ids: string[]) => Promise<void>;
    onMessage:       (cb: (msg: Record<string, unknown>) => void) => () => void;
  };

  /** The agent sandbox: an app-owned WSL distro running a container engine. */
  sandbox?: {
    /** Plan H1: build the pinned Claude Code / Codex image layer (downloads both CLIs). */
    buildHarness?: () => Promise<{ status: "ok" | "error"; message?: string }>;
    status:     () => Promise<SandboxStatus>;
    setup:      () => Promise<SandboxSetupResult>;
    start:      () => Promise<SandboxStatus>;
    stop:       () => Promise<void>;
    onProgress: (cb: (line: string) => void) => () => void;
    onStatus:   (cb: (s: SandboxStatus) => void) => () => void;
  };

  decomp: {
    start:       () => Promise<DecompStartResult>;
    connect:     (listOnly?: boolean) => Promise<{ status: "ok" | "missing" | "error"; output: string }>;
    useMemexModel: () => Promise<{ status: "ok" | "missing" | "error"; output: string }>;
    status: () => Promise<DecompStatus>;
    installAgent: (kind: DecompAgentKind) => Promise<DecompCommandResult & { job?: string }>;
    installJob: (id: string) => Promise<DecompCommandResult & { finished?: boolean }>;
    loginCommand: (kind: DecompAgentKind) => Promise<string>;
    open: () => Promise<DecompCommandResult>;
    installPage: () => Promise<void>;
    setup:       () => Promise<DecompSetupResult>;
    onSetupProgress: (cb: (line: string) => void) => () => void;
  };

  browserPane: {
    open:      (url?: string) => Promise<BrowserPaneState>;
    navigate:  (url: string) => Promise<BrowserPaneState>;
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) => Promise<void>;
    hide:      () => Promise<void>;
    back:      () => Promise<BrowserPaneState>;
    forward:   () => Promise<BrowserPaneState>;
    reload:    () => Promise<BrowserPaneState>;
    stop:      () => Promise<BrowserPaneState>;
    getState:  () => Promise<BrowserPaneState>;
    onState:   (cb: (state: BrowserPaneState) => void) => () => void;
  };

  lsp: {
    start:          (ext: string, rootUri: string) => Promise<boolean>;
    request:        (lang: string, rootUri: string, method: string, params: unknown) => Promise<unknown>;
    notify:         (lang: string, rootUri: string, method: string, params: unknown) => void;
    onNotification: (cb: (data: { lang: string; method: string; params: unknown }) => void) => () => void;
  };

  permissions: {
    request: (opts: { toolName: string; toolInput: Record<string, unknown>; callId: string }) =>
      Promise<{ approved: boolean; scope: "once" | "session" | "workspace" }>;
    /** A remembered grant for this tool in this workspace, if any. */
    check?: (opts: { toolName: string }) => Promise<"session" | "workspace" | null>;
    /** Remember an "always allow" choice. False when it could not be saved. */
    grant?: (opts: { toolName: string; scope: "session" | "workspace" }) => Promise<boolean>;
  };

  health: {
    check:    () => Promise<HealthPush>;
    getLast:  () => Promise<HealthPush | null>;
    onStatus: (cb: (s: HealthPush) => void) => () => void;
  };

  workspace: {
    getPolicy:    () => Promise<{ roots: string[]; mode: string; allowShell: boolean; allowWrite: boolean }>;
    setPolicy:    (policy: { roots?: string[]; mode?: string; allowShell?: boolean; allowWrite?: boolean }) => Promise<void>;
    addRoot:      (root: string) => Promise<void>;
    clearSession: () => Promise<void>;
  };

  git: {
    summary: (repoPath: string) => Promise<{
      isRepo: boolean; branch: string | null; ahead: number | null; behind: number | null; changed: number;
      lastCommit: { subject: string; when: string } | null;
    }>;
    changes: (repoPath: string) => Promise<Array<{ path: string; status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict" | "other" }>>;
    fileDiff: (repoPath: string, relativePath: string, untracked?: boolean) => Promise<{ diff: string; truncated: boolean }>;
  };

  worktrees: {
    list:  (repoPath?: string) => Promise<WorktreeRecord[]>;
    enter: (repoPath: string, baseRef?: string, label?: string) => Promise<WorktreeRecord>;
    exit:  (id: string, force?: boolean) => Promise<{ removed: boolean; branchDeleted: boolean; branch: string }>;
    merge: (id: string) => Promise<{ merged: boolean; branch: string; targetBranch: string; removed: boolean; branchDeleted: boolean }>;
  };

  config: {
    getAll:        () => Promise<RuntimeProfile[]>;
    getActive:     () => Promise<RuntimeProfile>;
    setActive:     (id: string) => Promise<boolean>;
    save:          (profile: Partial<RuntimeProfile> & { name: string; providerType: ProviderType; agentRuntime: string; mempalace: string }) => Promise<RuntimeProfile>;
    delete:        (id: string) => Promise<boolean>;
    getUrls:       () => Promise<{ agentRuntime: string; mempalace: string; ollama: string }>;
    getWizardDone: () => Promise<boolean>;
    setWizardDone: () => Promise<void>;
    requireWizard: () => Promise<void>;
    onChange:      (cb: (profile: RuntimeProfile) => void) => () => void;
  };

  runs: {
    start:     (opts: Record<string, unknown>) => Promise<RunRecord>;
    end:       (id: string, status: "done" | "error" | "cancelled") => Promise<void>;
    addEvent:  (id: string, type: string, payload: unknown) => Promise<void>;
    getRecent: (limit?: number) => Promise<RunRecord[]>;
    getEvents: (id: string) => Promise<RunEvent[]>;
  };

  artifacts: {
    add:        (rec: Omit<ArtifactRecord, "id" | "createdAt">)  => Promise<ArtifactRecord>;
    forRun:     (runId: string)                                   => Promise<ArtifactRecord[]>;
    forSession: (sessionId: string)                               => Promise<ArtifactRecord[]>;
    recent:     (limit?: number)                                  => Promise<ArtifactRecord[]>;
  };

  engines: {
    /** Registry status: every engine (configured, GPU lane, discovered), reachable or not.
     * `refresh` re-probes now instead of returning the last background pass. */
    status?: (refresh?: boolean) => Promise<EngineSnapshot>;
    onStatus?: (cb: (snapshot: EngineSnapshot) => void) => () => void;
    list:   () => Promise<EngineDescriptor[]>;
    models: (engineId: string) => Promise<EngineModel[]>;
    /** Candidates for a lane the wizard has discovered but not stored. `{ id }`
     * only, and the same `EngineModel` rows as `models` — a model is not treated as
     * universally qualified for per-role work here, so no capability field exists on
     * a row. D4 answers that separately, one call per `engineId`/`model` pair. */
    modelsFor: (lane: { id: string }) => Promise<EngineModel[]>;
    /** D4 — what the engine reports about one model, for the feature the user is
     * choosing it for. `{ id, model }` resolved against the stored `engines` map, and
     * the address probed is the one the file holds; main issues the `POST /api/show`
     * because a renderer fetch cannot leave the active profile's URLs.
     *
     * `source` is `"reported"` or `"unknown"`, never a guess: an engine that stayed
     * silent must read as unverifiable in the UI, not as a pass. Answers are cached in
     * main per `engineId:model`, so this is cheap enough to call once per visible row. */
    capabilities: (lane: { id: string; model: string }) => Promise<CapabilityReport>;
    /** Download a tag onto an Ollama lane. Progress arrives through `onProgress`. */
    pull: (req: { id: string; model: string; jobId: string }) => Promise<{ ok: boolean; error?: string }>;
    /** Ask the user for a .gguf or Modelfile. The path stays in main; only a token returns. */
    pickModelFile: () => Promise<PickedModelFile | null>;
    /** Create a model on an Ollama lane from a picked file. */
    importModel: (req: { id: string; token: string; name: string; jobId: string }) => Promise<{ ok: boolean; error?: string; unsupported?: string[] }>;
    onProgress: (listener: (progress: ModelTransferProgress) => void) => () => void;
  };

  /** D2 — the routing table `config.json` carries, plus what is wrong with it.
   * `set` refuses without writing when the table is invalid. `runMap` is D1c: the
   * sparse role->model map for one run, resolved in main from the stored table. */
  routing: {
    get:      () => Promise<RoutingState>;
    set:      (next: RoutingConfig) => Promise<RoutingResult>;
    validate: (next: unknown) => Promise<RoutingIssue[]>;
    runMap:   () => Promise<Record<string, string>>;
    runRoutes?: () => Promise<Record<string, import("../../electron/routing-config").RoleEngineRoute>>;
    /** Role models, routes and fallback notices for one run, from one consistent read. */
    runPlan?: () => Promise<RolePlan>;
    /** Routes for every bindable role to the engine serving `model`; empty when no answering engine serves it. */
    modelRoutes?: (model: string) => Promise<Record<string, import("../../electron/routing-config").RoleEngineRoute>>;
    onChange?: (cb: () => void) => () => void;
  };

  gpuLanes: {
    list: () => Promise<GpuLane[]>;
    start: (uuid: string, runtimeHost: string) => Promise<{ ok: boolean; lane?: GpuLane & { runtimeBaseUrl: string }; error?: string }>;
    stop: (uuid: string) => Promise<{ ok: boolean; error?: string }>;
  };

  /** D5 — the model hosts the *runtime* reports, read from the active profile's
   * own address. An empty `nodes` list means unread, not unavailable: the role
   * editor must keep working when this cannot be read. This is runtime-reported
   * topology; configured role-to-engine lanes live separately in routing. */
  runtime: {
    nodes:    () => Promise<RuntimeTopology>;
  };

  /* Model providers the harness supports (D6). The key is write-only from here: it
   * goes to main, main hands it to the runtime, and no call on this side can read a
   * stored key back — `catalog` reports connected/not/unknown, never the secret. */
  vault?: {
    sources: () => Promise<Array<{ id: string; label: string; note: string | null; kind: "api" | "tool"; needsEndpoint: boolean }>>;
    detect:  (source: string) => Promise<VaultImportResult>;
    list:    () => Promise<VaultEntry[]>;
    import:  (source: string, apiKey: string, endpoint?: string) => Promise<VaultImportResult>;
    refresh: (source: string) => Promise<VaultImportResult>;
    select:  (source: string, models: string[]) => Promise<VaultEntry | null>;
    remove:  (source: string) => Promise<boolean>;
    sync:    () => Promise<Array<{ id: string; ok: boolean; detail: string }>>;
    usage?:  () => Promise<VaultUsage[]>;
  };

  providers: {
    catalog:    () => Promise<ProviderCatalog>;
    connect:    (provider: string, apiKey: string, label: string) => Promise<ConnectResult>;
    disconnect: (provider: string) => Promise<ConnectResult>;
    /** D7 — replace the offered subset of a gateway's catalogue. The whole list goes
     * on every write because the runtime stores it as one value; an empty array is the
     * answer "offer none", not a no-op. */
    setSelection: (provider: string, models: string[]) => Promise<SelectionResult>;
  };

  ollama: {
    listModels:      () => Promise<OllamaModel[]>;
    contextLength:   (model: string) => Promise<number | null>;
    getLoadedModels: () => Promise<LoadedOllamaModel[]>;
    unloadModel:     (model?: string) => Promise<{ ok: boolean; unloaded: string[] }>;
    loadModel:       (model: string, baseUrl?: string) => Promise<{ ok: boolean; host?: string; error?: string; sizeVram?: number; attempts?: Array<{ host: string; outcome: string; detail?: string }> }>;
  };

  gauntlet: {
    create: (input: Omit<GauntletHandoff, "id" | "version" | "createdAt" | "updatedAt" | "status" | "completed" | "pending" | "deficits" | "phase" | "nextAction" | "clarifications"> & Partial<Pick<GauntletHandoff, "status" | "completed" | "pending" | "deficits" | "phase" | "nextAction">>) => Promise<GauntletHandoff>;
    get: (id: string) => Promise<GauntletHandoff | null>;
    forSession: (sessionId: string) => Promise<GauntletHandoff[]>;
    patch: (id: string, patch: Partial<GauntletHandoff>) => Promise<GauntletHandoff | null>;
    accept: (id: string, owner: string) => Promise<GauntletHandoff | null>;
    resume: (id: string, clarification: string) => Promise<GauntletHandoff | null>;
  };

  /** Real skills from a GitHub repository: list what it holds, download chosen folders
   * at a pinned commit, install behind one permission question per skill folder. */
  skillRepo: {
    list: (repo: string) => Promise<
      | { ok: true; repo: string; sha: string; skills: Array<{ dir: string; name: string; fileCount: number }>; truncated: boolean }
      | { ok: false; reason: string }>;
    fetch: (repo: string, sha: string, dir: string) => Promise<
      | { ok: true; repo: string; sha: string; dir: string; files: Array<{ path: string; content: string }>; skipped: string[] }
      | { ok: false; reason: string }>;
    install: (payload: { slug: string; files: Array<{ path: string; content: string }>; source: { repo: string; sha: string; dir: string } }) =>
      Promise<{ ok: true; written: string[]; replaced: boolean } | { ok: false; reason: string }>;
  };

  skills: {
    isApproved: (context: SkillApprovalContext) => Promise<boolean>;
    listApprovals: () => Promise<SkillApprovalRecord[]>;
    grant: (context: SkillApprovalContext) => Promise<boolean>;
    revoke: (context: SkillApprovalContext) => Promise<boolean>;
    scan: (context: SkillApprovalContext) => Promise<import("../types/memex").SkillEntry[]>;
  };

  /** Saved agent builds, one file each (electron/deck-store.ts). */
  deck: {
    list: () => Promise<{ builds: AgentBuild[]; skipped: Array<{ file: string; reason: string }> }>;
    save: (build: AgentBuild) => Promise<AgentBuild>;
    remove: (id: string) => Promise<boolean>;
  };

  /** Guided-setup network scan: the first host answering each service on this
   * machine or the private subnets it is attached to. Only runs when asked. */
  discovery: {
    scanLan: () => Promise<{ harness: string | null; ollama: string | null; mempalace: string | null }>;
  };

  localLlm: {
    inspect: () => Promise<LocalLlmInspection>;
    pullModel: (ollamaUrl: string, model: string) => Promise<{ ok: boolean; error?: string }>;
    activate: (config: { harnessUrl: string; mempalaceUrl: string; ollamaUrl: string; openWebUiUrl?: string; comfyUiUrl?: string; model: string }) => Promise<RuntimeProfile>;
    openOllamaDownload: () => Promise<void>;
  };

  devTools: {
    inspectUnreal: () => Promise<{ configured: UnrealEngineInstall | null; detected: UnrealEngineInstall[] }>;
    configureUnreal: (root: string) => Promise<UnrealEngineInstall | null>;
    openUnrealInstall: () => Promise<void>;
  };

  shortcuts: {
    get: () => Promise<ShortcutConfig>;
    set: (sc: Partial<ShortcutConfig>) => Promise<ShortcutConfig>;
  };

  evals: {
    getCases:     ()                                    => Promise<EvalCase[]>;
    saveCase:     (c: Partial<EvalCase>)                => Promise<EvalCase>;
    deleteCase:   (id: string)                          => Promise<void>;
    getResults:   (caseId?: string)                     => Promise<EvalResult[]>;
    startResult:  (caseId: string, runId?: string, model?: string) => Promise<EvalResult>;
    updateResult: (id: string, patch: Partial<EvalResult>) => Promise<EvalResult | null>;
  };

  hooks: {
    getAll: ()                                          => Promise<Hook[]>;
    save:   (hook: Partial<Hook> & { name: string; event: HookEvent; command: string }) => Promise<Hook>;
    delete: (id: string)                                => Promise<boolean>;
  };

  openscad: {
    render: (params: RenderParams) => Promise<OpenScadResult>;
    export: (params: RenderParams) => Promise<OpenScadResult>;
  };

  pioneers: {
    popOut: (snapshot: PioneersSnapshot) => Promise<{ opened: boolean; error?: string }>;
    update: (snapshot: PioneersSnapshot) => void;
    getSnapshot: () => Promise<PioneersSnapshot | null>;
    isOpen: () => Promise<boolean>;
    close: () => Promise<void>;
    onSnapshot: (cb: (snapshot: PioneersSnapshot) => void) => () => void;
  };

  onQuickSubmit: (cb: (text: string) => void) => void;
  onOpenPath:    (cb: (path: string) => void) => void;
}

/** Run state mirrored from the main window into the Pioneers pop-out. */
export interface PioneersSnapshot {
  events: import("../types/memex").MessageEvent[];
  active: boolean;
  workspaceKey: string;
}

declare global {
  interface Window { memex?: MemexBridge; }
}

export const isDesktop = (): boolean =>
  typeof window !== "undefined" && window.memex?.isDesktop === true;

export const desktop = (): MemexBridge | null =>
  typeof window !== "undefined" ? (window.memex ?? null) : null;

export interface VaultModel { id: string; label: string; context: number; pricing?: { inputPerM: number; outputPerM: number } }
export type SandboxState = "unsupported" | "wsl-missing" | "not-installed" | "stopped" | "running";
export interface SandboxStatus { state: SandboxState; detail: string }
export interface SandboxSetupResult { status: "ok" | "restart-required" | "unsupported" | "error"; message?: string }
export interface VaultUsage { id: string; supported: boolean; used?: number; limit?: number | null; detail: string }
export interface VaultEntry { id: string; adapter: string; kind: "api" | "tool"; label: string; baseUrl: string; models: VaultModel[]; selected: string[]; importedAt: string; keyReadable?: boolean }
export interface VaultImportResult { ok: boolean; detail: string; models: VaultModel[] }
