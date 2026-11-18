/**
 * Decides whether the app runs the harness itself, finds what it needs, and keeps the rest of the app pointed at it.
 *
 * Kept free of Electron and the file system (both are passed in) so the decisions can be tested.
 */
import type { ManagedHarnessSettings, RuntimeProfile } from "./config-store";
import { buildHarnessEnv } from "./harness-env";
import type { HarnessStatus } from "./harness-supervisor";

export type Resolution =
  | { enabled: false }
  | { enabled: true; error: string }
  | { enabled: true; python: string; agentsDir: string };

export interface ResolveInput {
  env: Record<string, string | undefined>;
  settings: ManagedHarnessSettings;
  appPath: string;
  resourcesPath: string;
  userData: string;
  isPackaged: boolean;
  platform: string;
  exists(path: string): boolean;
}

const join = (...parts: string[]) => parts.join("/").replace(/[\\/]+/g, "/");

export function resolveManagedHarness(input: ResolveInput): Resolution {
  const on = input.env.MEMEX_MANAGED_HARNESS === "1" || input.settings.managed === true;
  if (!on) return { enabled: false };

  const bundledPython = input.platform === "win32" ? join(input.userData, "runtime", "python", "python.exe") : join(input.userData, "runtime", "python", "bin", "python3");
  const python = (input.env.MEMEX_PYTHON || input.settings.python || "").trim() || bundledPython;
  if (!input.exists(python)) {
    return { enabled: true, error: `No Python runtime was found at ${python}. Set MEMEX_PYTHON, or the harness.python setting, to a Python that has the harness's packages installed.` };
  }
  const agentsDir = input.isPackaged ? join(input.resourcesPath, "harness", "agents") : join(input.appPath, "runtime", "agents");
  if (!input.exists(join(agentsDir, "main.py"))) {
    return { enabled: true, error: `The harness code was not found at ${agentsDir} (no main.py).` };
  }
  return { enabled: true, python, agentsDir };
}

/** Provision the app-owned Python for every enabled managed session, even when an older executable already exists. */
export function shouldProvisionManagedRuntime(input: {
  resolution: Resolution;
  env: Record<string, string | undefined>;
  settings: ManagedHarnessSettings;
}): boolean {
  if (!input.resolution.enabled) return false;
  return !((input.env.MEMEX_PYTHON || "").trim() || (input.settings.python || "").trim());
}

/** What the harness is told, from the saved profile. It runs the built-in memory, so no separate memory address is passed. */
export function environmentForHarness(
  profile: Pick<RuntimeProfile, "ollama" | "localServices" | "externalMcpServers">,
  dirs: { dataDir: string; memoryDir: string; modelsDir: string },
  tokenEncryptionKey: string | null,
  embedder?: string,
  sessionSandboxNetwork?: string,
  sandboxConfig?: string,
  judge?: { url: string; model: string; mode?: "shadow" | "active" },
  ollamaPolicy?: { localHosts: string[]; allowedOllamaHosts: string[] },
): Record<string, string> {
  return buildHarnessEnv(
    { agentRuntime: "", mempalace: "", ollama: profile.ollama, localServices: profile.localServices,
      externalMcpServers: profile.externalMcpServers },
    { ...dirs, tokenEncryptionKey: tokenEncryptionKey ?? undefined, embedder, sessionSandboxNetwork, sandboxConfig,
      judgeUrl: judge?.url, judgeModel: judge?.model, judgeMode: judge?.mode,
      localHosts: ollamaPolicy?.localHosts, allowedOllamaHosts: ollamaPolicy?.allowedOllamaHosts },
  );
}

/** The slice of ConfigStore this needs. */
export interface OverrideTarget {
  setRuntimeOverride(override: { agentRuntime: string; mempalace: string } | null): void;
}

/**
 * Applies a supervisor status to the app: while the harness is ready, the app addresses it (and its built-in memory);
 * otherwise the saved profile applies again. Returns whether the effective address changed, so the caller can tell the
 * renderer.
 */
export function applyStatusToConfig(target: OverrideTarget, status: Pick<HarnessStatus, "state" | "baseUrl">, lastApplied: string | null): { applied: string | null; changed: boolean } {
  const next = status.state === "ready" && status.baseUrl ? status.baseUrl : null;
  if (next === lastApplied) return { applied: next, changed: false };
  target.setRuntimeOverride(next ? { agentRuntime: next, mempalace: `${next}/memory` } : null);
  return { applied: next, changed: true };
}

/** A WebSocket URL for the harness with the secret in its query string, for the renderer to connect with. */
export function webSocketUrl(connection: { baseUrl: string; secret: string } | null, path: string): string | null {
  if (!connection) return null;
  const url = new URL(path.startsWith("/") ? path : `/${path}`, connection.baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("memex_secret", connection.secret);
  return url.toString();
}

/**
 * Adds the secret to a WebSocket address the renderer wants to open, but only if it really is the harness this app runs
 * and a path the app is meant to open. Anything else gets null: the secret is not handed out for other addresses.
 */
export function authorizeWebSocketUrl(connection: { baseUrl: string; secret: string } | null, url: string, allowedPrefixes: string[]): string | null {
  if (!connection) return null;
  try {
    const target = new URL(url);
    const base = new URL(connection.baseUrl);
    const sameOrigin = target.hostname === base.hostname && target.port === base.port && (target.protocol === "ws:" || target.protocol === "http:");
    if (!sameOrigin || target.pathname.includes("..") || !allowedPrefixes.some((p) => target.pathname.startsWith(p))) return null;
    target.searchParams.set("memex_secret", connection.secret);
    return target.toString();
  } catch { return null; }
}
