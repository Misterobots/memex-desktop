/** Native health loop — probes all three endpoints, pushes health:status to renderer. */
import { ipcMain, BrowserWindow } from "electron";
import type { ConfigStore } from "./config-store";
import { classifyHealthResponse, type NativeConnectionStatus } from "./health-status";
import { summariseOllama, type EngineStatus } from "./engine-status";

export interface HealthStatus {
  agentRuntime: NativeConnectionStatus;
  mempalace:    NativeConnectionStatus;
  /** Connected when ANY allowed Ollama engine answers, not only the profile's URL. */
  ollama:       NativeConnectionStatus;
  /** Which Ollama engines exist and which answered, so the UI can name them. */
  ollamaEngines?: Array<{ id: string; label: string; reachable: boolean; managedGpuLane?: boolean; source: string; baseUrl?: string }>;
  /** Label of the engine that answered, when one did. */
  ollamaVia?:   string | null;
  /** Plain-language next step when no Ollama engine answers; empty otherwise. */
  ollamaFix?:   string;
  /** True only when no Ollama engine exists or answers (the only time "start Ollama" is right). */
  ollamaSuggestStart?: boolean;
  checkedAt:    string;
}

let timer:      ReturnType<typeof setInterval> | null = null;
let lastStatus: HealthStatus | null = null;

export type HarnessHeaders = (url: string) => Record<string, string> | null;

/** Supplies the engine registry's statuses (engine-monitor.ts). `force` re-probes now. */
export type EngineStatusProvider = (force: boolean) => Promise<readonly EngineStatus[] | null>;
let engineStatuses: EngineStatusProvider | null = null;
export function setEngineStatusProvider(provider: EngineStatusProvider | null): void { engineStatuses = provider; }

async function probe(url: string, headersFor?: HarnessHeaders): Promise<NativeConnectionStatus> {
  try {
    const r = await fetch(url, { headers: headersFor?.(url) ?? undefined, signal: AbortSignal.timeout(4000) });
    return classifyHealthResponse(r.status);
  } catch { return "disconnected"; }
}

export async function checkHealth(config: ConfigStore, headersFor?: HarnessHeaders, force = false): Promise<HealthStatus> {
  const { agentRuntime, mempalace, ollama } = config.getUrls();
  const runtimeHealthUrl = `${agentRuntime}/api/v1/health/nodes`;
  const [runtime, mp, ollamaEngines] = await Promise.all([
    probe(runtimeHealthUrl, headersFor),
    probe(`${mempalace}/health`, headersFor),
    // Ollama is probed directly (not through the harness node report, which can be
    // stale) across EVERY engine the registry knows: GPU lanes, other ports, allowed
    // remotes. The profile's own URL is one engine among them.
    engineStatuses ? engineStatuses(force).catch(() => null) : Promise.resolve(null),
  ]);
  if (!ollamaEngines) {
    // No registry: the profile's configured service is the only engine.
    return { agentRuntime: runtime, mempalace: mp, ollama: await probe(`${ollama}/api/tags`), checkedAt: new Date().toISOString() };
  }
  const summary = summariseOllama(ollamaEngines);
  return {
    agentRuntime: runtime,
    mempalace:    mp,
    ollama:       summary.state,
    ollamaEngines: summary.engines,
    ollamaVia:    summary.via,
    ollamaFix:    summary.fix,
    ollamaSuggestStart: summary.suggestStartOllama,
    checkedAt:    new Date().toISOString(),
  };
}

export function startHealthLoop(config: ConfigStore, getMain: () => BrowserWindow | null, headersFor?: HarnessHeaders): void {
  if (timer) clearInterval(timer);
  const tick = async () => {
    lastStatus = await checkHealth(config, headersFor);
    getMain()?.webContents.send("health:status", lastStatus);
  };
  tick();
  timer = setInterval(tick, 30_000);
}

export function registerHealthIpc(config: ConfigStore, getMain: () => BrowserWindow | null, headersFor?: HarnessHeaders): void {
  ipcMain.handle("health:check", async () => {
    lastStatus = await checkHealth(config, headersFor, true);
    getMain()?.webContents.send("health:status", lastStatus);
    return lastStatus;
  });
  ipcMain.handle("health:getLast", () => lastStatus);
}
