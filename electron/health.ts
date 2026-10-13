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

async function agentHealth(url: string, headersFor?: HarnessHeaders): Promise<{ agentRuntime: NativeConnectionStatus; ollama: NativeConnectionStatus }> {
  try {
    const r = await fetch(url, { headers: headersFor?.(url) ?? undefined, signal: AbortSignal.timeout(4000) });
    const agentRuntime = classifyHealthResponse(r.status);
    if (agentRuntime !== "connected") return { agentRuntime, ollama: "disconnected" };
    const body = await r.json() as { nodes?: Array<{ healthy?: boolean }> };
    return {
      agentRuntime,
      // Health still reads the nodes the harness reports, because a desktop
      // process cannot reliably reach the Docker-internal Ollama address. Note
      // that this is only a connected/disconnected signal: what models *exist*
      // comes from engine-registry.ts now, not from this node list — folding
      // inference health onto the registry is the remaining half of D1.
      ollama: Array.isArray(body.nodes) && body.nodes.some((node) => node.healthy === true) ? "connected" : "disconnected",
    };
  } catch {
    return { agentRuntime: "disconnected", ollama: "disconnected" };
  }
}

async function check(config: ConfigStore, headersFor?: HarnessHeaders): Promise<HealthStatus> {
  const { agentRuntime, mempalace } = config.getUrls();
  const [runtimeHealth, mp] = await Promise.all([
    // The harness reports its model-node registry; this is the authoritative
    // model-health signal for the active profile.
    agentHealth(`${agentRuntime}/api/v1/health/nodes`, headersFor),
    probe(`${mempalace}/health`, headersFor),
  ]);
  return {
    agentRuntime: runtimeHealth.agentRuntime,
    mempalace:    mp,
    ollama:       runtimeHealth.ollama,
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
