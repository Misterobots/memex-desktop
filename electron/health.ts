/** Native health loop — probes all three endpoints, pushes health:status to renderer. */
import { ipcMain, BrowserWindow } from "electron";
import type { ConfigStore } from "./config-store";
import { classifyHealthResponse, type NativeConnectionStatus } from "./health-status";

export interface HealthStatus {
  agentRuntime: NativeConnectionStatus;
  mempalace:    NativeConnectionStatus;
  ollama:       NativeConnectionStatus;
  checkedAt:    string;
}

let timer:      ReturnType<typeof setInterval> | null = null;
let lastStatus: HealthStatus | null = null;

export type HarnessHeaders = (url: string) => Record<string, string> | null;

async function probe(url: string, headersFor?: HarnessHeaders): Promise<NativeConnectionStatus> {
  try {
    const r = await fetch(url, { headers: headersFor?.(url) ?? undefined, signal: AbortSignal.timeout(4000) });
    return classifyHealthResponse(r.status);
  } catch { return "disconnected"; }
}

async function check(config: ConfigStore, headersFor?: HarnessHeaders): Promise<HealthStatus> {
  const { agentRuntime, mempalace, ollama } = config.getUrls();
  const runtimeHealthUrl = `${agentRuntime}/api/v1/health/nodes`;
  const [runtime, mp, ollamaHealth] = await Promise.all([
    probe(runtimeHealthUrl, headersFor),
    probe(`${mempalace}/health`, headersFor),
    // Ollama's Windows-facing service URL is stored separately from any
    // runtimeBaseUrl used inside Docker. Probe the configured service directly
    // so a stale or unavailable harness node report cannot hide a live daemon.
    probe(`${ollama}/api/tags`),
  ]);
  return {
    agentRuntime: runtime,
    mempalace:    mp,
    ollama:       ollamaHealth,
    checkedAt:    new Date().toISOString(),
  };
}

export function startHealthLoop(config: ConfigStore, getMain: () => BrowserWindow | null, headersFor?: HarnessHeaders): void {
  if (timer) clearInterval(timer);
  const tick = async () => {
    lastStatus = await check(config, headersFor);
    getMain()?.webContents.send("health:status", lastStatus);
  };
  tick();
  timer = setInterval(tick, 30_000);
}

export function registerHealthIpc(config: ConfigStore, getMain: () => BrowserWindow | null, headersFor?: HarnessHeaders): void {
  ipcMain.handle("health:check", async () => {
    lastStatus = await check(config, headersFor);
    getMain()?.webContents.send("health:status", lastStatus);
    return lastStatus;
  });
  ipcMain.handle("health:getLast", () => lastStatus);
}
