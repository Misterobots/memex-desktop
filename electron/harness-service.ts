/**
 * The app's own harness, as the rest of the main process sees it. Wires the pure pieces (managed-harness.ts, harness-key.ts,
 * harness-supervisor.ts) to Electron: where the app keeps things, the OS keychain, and telling the window what changed.
 *
 * Off unless asked for (the `harness.managed` setting or MEMEX_MANAGED_HARNESS=1); an install that points at a harness
 * elsewhere behaves exactly as before.
 */
import { app, safeStorage, type BrowserWindow } from "electron";
import { randomBytes } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import type { ConfigStore } from "./config-store";
import { loadOrCreateHarnessKey } from "./harness-key";
import { embedderEnvValue, normalizeEmbedder } from "./embedder-setting";
import { HarnessSupervisor, type HarnessStatus } from "./harness-supervisor";
import { nodeDeps } from "./harness-supervisor-node";
import { applyStatusToConfig, authorizeWebSocketUrl, environmentForHarness, resolveManagedHarness, shouldProvisionManagedRuntime } from "./managed-harness";
import { provisionRuntime } from "./runtime-provisioner";
import { nodeProvisionDeps } from "./runtime-provisioner-node";
import { getCurrentUid } from "./identity";
import { allowedRemoteOllama } from "./ollama-host-policy";
import { localAddresses } from "./local-addresses";

export type ServiceStatus =
  | HarnessStatus
  | { state: "disabled" }
  | { state: "unavailable"; error: string };

/** Paths the renderer may ask for a WebSocket on. Today only the remote-CAD pairing relay. */
const WEBSOCKET_PREFIXES = ["/api/v1/pairing/"];

export class HarnessService {
  private supervisor: HarnessSupervisor | null = null;
  private applied: string | null = null;
  private unavailable: string | null = null;
  private statusListeners: Array<(status: ServiceStatus) => void> = [];

  private engineHosts: { hosts: string[]; laneHosts: string[] } | null = null;
  private pushedHostsTo: string | null = null;

  constructor(private readonly config: ConfigStore, private readonly getMain: () => BrowserWindow | null) {
    // A (re)started runtime has forgotten the engines; tell it again as soon as it answers.
    this.statusListeners.push((status) => {
      if (status.state === "ready" && "baseUrl" in status && status.baseUrl !== this.pushedHostsTo) void this.pushEngineHosts();
    });
  }

  /**
   * Every Ollama engine the desktop can use (saved, discovered, any port), so the runtime's host selection and
   * chat gate find a model however it was added. GPU lanes go as their own tier.
   */
  setEngineHosts(next: { hosts: string[]; laneHosts: string[] }): void {
    const clean = (list: string[]) => [...new Set(list.map((h) => h.trim().replace(/\/+$/, "")).filter(Boolean))].sort();
    const value = { hosts: clean(next.hosts), laneHosts: clean(next.laneHosts) };
    if (this.engineHosts && JSON.stringify(value) === JSON.stringify(this.engineHosts)) return;
    this.engineHosts = value;
    void this.pushEngineHosts();
  }

  private async pushEngineHosts(): Promise<void> {
    const status = this.status();
    if (!this.engineHosts || status.state !== "ready" || !("baseUrl" in status) || !status.baseUrl) return;
    const url = new URL("/api/v1/engines/hosts", status.baseUrl).toString();
    const auth = this.headersFor(url);
    if (!auth?.Authorization) return;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json", "X-authentik-uid": getCurrentUid(), "X-desktop-client": "memex-desktop" },
        body: JSON.stringify({ hosts: this.engineHosts.hosts, lane_hosts: this.engineHosts.laneHosts }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) this.pushedHostsTo = status.baseUrl;
      else console.warn(`[harness] engine hosts were refused: HTTP ${response.status}`);
    } catch (error) {
      console.warn(`[harness] could not send engine hosts: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Starts the harness if the app is set up to run one. Resolves when it answers or has failed; never throws. */
  async startIfEnabled(): Promise<ServiceStatus> {
    try {
      const userData = app.getPath("userData");
      let resolution = resolveManagedHarness({
        env: process.env, settings: this.config.getHarnessSettings(), appPath: app.getAppPath(), resourcesPath: process.resourcesPath,
        userData, isPackaged: app.isPackaged, platform: process.platform, exists: existsSync,
      });
      if (!resolution.enabled) return this.status();
      // Refresh the app-owned runtime on every managed startup. The provisioner
      // reuses a matching manifest and atomically replaces stale installations.
      // A specifically configured interpreter remains the user's responsibility.
      const settings = this.config.getHarnessSettings();
      if (shouldProvisionManagedRuntime({ resolution, env: process.env, settings })) {
        const payload = app.isPackaged ? join(process.resourcesPath, "harness", "native") : join(app.getAppPath(), "runtime", "native");
        const provisioned = await provisionRuntime(join(payload, "manifest.json"), payload, join(userData, "runtime"), nodeProvisionDeps());
        if (provisioned.state === "unavailable") { this.unavailable = provisioned.error; this.announce(); return this.status(); }
        resolution = resolveManagedHarness({
          env: process.env, settings: this.config.getHarnessSettings(), appPath: app.getAppPath(), resourcesPath: process.resourcesPath,
          userData, isPackaged: app.isPackaged, platform: process.platform, exists: existsSync,
        });
      }
      if (!resolution.enabled) return this.status();
      if ("error" in resolution) { this.unavailable = resolution.error; this.announce(); return this.status(); }
      this.unavailable = null;

      const key = loadOrCreateHarnessKey(
        join(userData, "harness-key.bin"), safeStorage,
        { read: (path) => { try { return readFileSync(path); } catch { return null; } }, write: (path, data) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, data); } },
        () => randomBytes(32),
      );
      const env = environmentForHarness(this.config.getActive(), {
        dataDir: join(userData, "harness-data"), memoryDir: join(userData, "memory"), modelsDir: join(userData, "models"),
      }, key?.key ?? null, embedderEnvValue(this.config.getEmbedder()),
      process.env.MEMEX_SESSION_SANDBOX_NETWORK?.trim() || (process.platform === "win32" ? "bridge" : undefined),
      join(userData, "sandbox", "engine.json"), this.config.getJudge(),
      { localHosts: await localAddresses().catch(() => []), allowedOllamaHosts: allowedRemoteOllama(this.config.getRouting().engines) });

      this.supervisor = new HarnessSupervisor({
        python: resolution.python, agentsDir: resolution.agentsDir, dataDir: join(userData, "harness-run"),
        env, parentEnv: process.env, onStatus: () => this.onSupervisorStatus(),
      }, nodeDeps(join(userData, "logs", "harness.log")));
      return await this.supervisor.start();
    } catch (e: any) {
      this.unavailable = `could not start the harness: ${e?.message ?? e}`;
      this.announce();
      return this.status();
    }
  }

  async stop(reason?: string): Promise<void> {
    await this.supervisor?.stop(reason);
    this.supervisor = null;
    this.onSupervisorStatus();
  }

  /** Assigns the embedder the runtime routes with, and restarts the harness so it takes effect. Memory is unaffected. */
  async setEmbedder(setting: unknown): Promise<ServiceStatus> {
    const wasRunning = this.isRunning();
    this.config.setHarnessSettings({ embedder: normalizeEmbedder(setting) });
    if (!wasRunning) return this.status();
    await this.stop("restart: the embedder setting changed");
    return this.startIfEnabled();
  }

  /** Save profile-scoped MCP servers and restart the managed harness to apply them. */
  async setExternalMcpServers(value: unknown): Promise<{ servers: import("./config-store").ExternalMcpServer[]; status: ServiceStatus }> {
    const servers = this.config.setExternalMcpServers(this.config.getActiveId(), value);
    return { servers, status: await this.restartForProfile("MCP server settings were saved") };
  }

  /** Query external MCP status through the live managed connection; keep its launch secret in the main process. */
  async getExternalMcpStatus(): Promise<{ servers?: unknown[]; error?: string }> {
    const status = this.status();
    if (status.state !== "ready" || !status.baseUrl) {
      return { error: `Managed runtime is ${status.state}; external MCP status is unavailable.` };
    }
    const url = new URL("/api/v1/mcp/external/status", status.baseUrl).toString();
    const auth = this.headersFor(url);
    if (!auth?.Authorization) return { error: "Managed runtime authentication is unavailable." };
    try {
      const response = await fetch(url, {
        headers: {
          ...auth,
          "X-authentik-uid": getCurrentUid(),
          "X-authentik-username": getCurrentUid(),
          "X-desktop-client": "memex-desktop",
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) return { error: `MCP status request returned HTTP ${response.status}.` };
      const result = await response.json() as { servers?: unknown };
      if (!Array.isArray(result.servers)) return { error: "MCP status endpoint returned an invalid server list." };
      return { servers: result.servers };
    } catch (error: any) {
      return { error: `MCP status request failed: ${error?.message ?? "network error"}` };
    }
  }

  /** Restart the managed runtime after switching profiles with profile-scoped MCP settings. */
  async restartForProfile(reason = "the active profile changed"): Promise<ServiceStatus> {
    if (process.env.MEMEX_MANAGED_HARNESS !== "1" && !this.config.getHarnessSettings().managed) return this.status();
    await this.stop(`restart: ${reason}`);
    return this.startIfEnabled();
  }

  /** User-controlled opt-in. Stopping happens before changing the saved flag, so an external profile is never overwritten. */
  async setManaged(enabled: boolean): Promise<ServiceStatus> {
    await this.stop(enabled ? "restart: the built-in runtime was switched on" : "the built-in runtime was switched off");
    this.config.setHarnessSettings({ managed: enabled });
    this.unavailable = null;
    this.announce();
    return this.startIfEnabled();
  }

  isRunning(): boolean {
    const state = this.supervisor?.status().state;
    return !!state && state !== "stopped" && state !== "failed";
  }

  status(): ServiceStatus {
    if (this.supervisor) return this.supervisor.status();
    return this.unavailable ? { state: "unavailable", error: this.unavailable } : { state: "disabled" };
  }

  onStatus(listener: (status: ServiceStatus) => void): void {
    this.statusListeners.push(listener);
    listener(this.status());
  }

  /** The Authorization header for a request to the harness this app runs; null for any other address. */
  headersFor(url: string): Record<string, string> | null {
    return this.supervisor?.headersFor(url) ?? null;
  }

  /** A WebSocket URL with the secret added, for an address and path the harness really serves; null otherwise. */
  authorizeWebSocket(url: string): string | null {
    return authorizeWebSocketUrl(this.supervisor?.connection() ?? null, url, WEBSOCKET_PREFIXES);
  }

  private readyListeners: Array<(baseUrl: string) => void> = [];

  /** Called each time the harness comes up at an address it was not at before — first
   * start, restart, or a re-provisioned runtime. Every such harness starts with whatever
   * its own data directory holds, so state the app owns (provider keys) is pushed here. */
  onReady(listener: (baseUrl: string) => void): void {
    this.readyListeners.push(listener);
    if (this.applied) listener(this.applied);
  }

  private onSupervisorStatus(): void {
    const status = this.supervisor?.status() ?? { state: "stopped" as const, baseUrl: null };
    const result = applyStatusToConfig(this.config, status, this.applied);
    this.applied = result.applied;
    if (result.changed) this.getMain()?.webContents.send("config:changed", this.config.getEffectiveActivePublic());
    if (result.changed && result.applied) {
      for (const listener of this.readyListeners) {
        try { listener(result.applied); } catch { /* one listener must not stop the others */ }
      }
    }
    this.announce();
  }

  private announce(): void {
    this.getMain()?.webContents.send("harness:changed", this.status());
    for (const listener of this.statusListeners) {
      try { listener(this.status()); } catch { /* a listener must not disrupt harness supervision */ }
    }
  }
}
