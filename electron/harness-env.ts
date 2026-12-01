/**
 * The environment the harness is started with, derived from the app's own settings.
 *
 * The app's config.json is the one place addresses are set. The harness reads them from environment variables
 * (runtime/agents/config.py) and, with nothing set, talks only to this machine. This function is the whole
 * contract between the two: which setting becomes which variable. It is pure (no Electron, no I/O) so it can be
 * tested, and whatever starts the harness (a supervised process today, the bundled one later) just spreads the
 * result into the child's environment.
 *
 * Rules: only a value that is set and valid is passed; an unset setting means "leave the harness default";
 * the profile's API key is never passed; the one secret that is, the harness's own encryption key, only when the
 * caller supplies it (it comes from the OS keychain, see `tokenEncryptionKey`); nothing here names a machine.
 */
import type { RuntimeProfile } from "./config-store";
import { ollamaUrlPermitted } from "./ollama-host-policy";

export interface HarnessEnvOptions {
  /** Folder for the harness's own data (the memory palace, its sidecar). Becomes MEMEX_MEMORY_DIR. */
  memoryDir?: string;
  /** Folder for the harness's databases (conversations, runs, goals, preferences, saved keys). Becomes MEMEX_DATA_DIR. */
  dataDir?: string;
  /** Key that encrypts the API keys and tokens the harness stores. Generate once, keep in the OS keychain
   * (safeStorage) and pass it every start, so the database files alone cannot be read. Becomes TOKEN_ENCRYPTION_KEY. */
  tokenEncryptionKey?: string;
  /** Folder for downloaded models (the embedding model). Becomes MEMEX_MODELS_DIR. */
  modelsDir?: string;
  /** Model that distils conversations and builds the knowledge graph. Becomes MEMEX_EXTRACT_MODEL. */
  extractModel?: string;
  /** Open Design daemon address, when the user has set one up. */
  openDesignUrl?: string;
  /** A second Ollama machine, when the user runs one. */
  secondaryOllamaUrl?: string;
  /** Embedder the runtime's routing uses, when it is not the bundled one: "ollama:<model>". Becomes MEMEX_EMBEDDER. */
  embedder?: string;
  /** Docker network used by session sandboxes when the harness runs directly on the host. */
  sessionSandboxNetwork?: string;
  /** File describing the app's own sandbox engine (address, TLS client set, image). The runtime
   * reads it per call, so the engine can start or stop without restarting the harness. */
  sandboxConfig?: string;
  /** Decision-model judge for Code runs. Become MEMEX_JUDGE_URL and MEMEX_JUDGE_MODEL. */
  judgeUrl?: string;
  judgeModel?: string;
  /** "shadow" (judge alongside, record only) or "active" (judge decides). Becomes MEMEX_JUDGE_MODE. */
  judgeMode?: "shadow" | "active";
  /** This machine's own addresses. An Ollama address on one of them counts as local. Becomes MEMEX_LOCAL_HOSTS. */
  localHosts?: string[];
  /** Origins of Ollama engines explicitly set up as remote (`allowRemote: true`). Any other machine's Ollama is
   * dropped here and refused by the runtime. Becomes MEMEX_ALLOWED_OLLAMA_HOSTS. */
  allowedOllamaHosts?: string[];
}

/** The variables this function can set; the harness reads exactly these (see runtime/agents/config.py). */
export const HARNESS_ENV_KEYS = [
  "OLLAMA_HOST", "SECONDARY_OLLAMA_HOST", "MEMPALACE_API_URL", "MEMEX_HARNESS_PORT", "COMFYUI_HOST",
  "OPEN_DESIGN_URL", "MEMEX_EXTRACT_HOST", "MEMEX_EXTRACT_MODEL", "MEMEX_MEMORY_DIR", "MEMEX_MODELS_DIR",
  "MEMEX_DATA_DIR", "TOKEN_ENCRYPTION_KEY", "MEMEX_EMBEDDER", "MEMEX_EXTERNAL_MCP_SERVERS", "SESSION_SANDBOX_NETWORK", "MEMEX_SANDBOX_CONFIG",
  "MEMEX_JUDGE_URL", "MEMEX_JUDGE_MODEL", "MEMEX_JUDGE_MODE", "MEMEX_LOCAL_HOSTS", "MEMEX_ALLOWED_OLLAMA_HOSTS",
] as const;

function cleanUrl(value: string | undefined): string | undefined {
  const v = (value ?? "").trim().replace(/\/+$/, "");
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The port a harness URL listens on, when it is this machine (the only case where the app picks the port). */
function localPort(url: string | undefined): string | undefined {
  const v = cleanUrl(url);
  if (!v) return undefined;
  const u = new URL(v);
  return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) && u.port ? u.port : undefined;
}

/** True when `url` is the harness's own built-in memory (…/memory on the harness address), not a separate service. */
function isBuiltInMemory(memoryUrl: string, harnessUrl: string | undefined): boolean {
  const harness = cleanUrl(harnessUrl);
  return !!harness && memoryUrl === `${harness}/memory`;
}

export function buildHarnessEnv(profile: Pick<RuntimeProfile, "agentRuntime" | "mempalace" | "ollama" | "localServices" | "externalMcpServers">,
                                opts: HarnessEnvOptions = {}): Record<string, string> {
  const env: Record<string, string> = {};
  const set = (key: (typeof HARNESS_ENV_KEYS)[number], value: string | undefined) => {
    if (value) env[key] = value;
  };

  // Memex's Ollama is this machine's unless an engine was explicitly set up as remote. A profile that names
  // another machine (an inherited home-lab address) leaves the harness on its local default instead.
  const localHosts = opts.localHosts ?? [];
  const allowedOllama = opts.allowedOllamaHosts ?? [];
  const permitted = (url: string | undefined) => (url && ollamaUrlPermitted(url, localHosts, allowedOllama) ? url : undefined);
  const ollama = permitted(cleanUrl(profile.ollama));
  set("OLLAMA_HOST", ollama);
  set("SECONDARY_OLLAMA_HOST", permitted(cleanUrl(opts.secondaryOllamaUrl)));
  set("MEMEX_LOCAL_HOSTS", localHosts.join(",") || undefined);
  set("MEMEX_ALLOWED_OLLAMA_HOSTS", allowedOllama.join(",") || undefined);
  set("MEMEX_EXTRACT_HOST", ollama);
  set("MEMEX_EXTRACT_MODEL", (opts.extractModel ?? "").trim() || undefined);

  const memory = cleanUrl(profile.mempalace);
  if (memory && !isBuiltInMemory(memory, profile.agentRuntime)) set("MEMPALACE_API_URL", memory);   // a separate memory service

  set("MEMEX_HARNESS_PORT", localPort(profile.agentRuntime));
  set("COMFYUI_HOST", cleanUrl(profile.localServices?.comfyUi));
  set("OPEN_DESIGN_URL", cleanUrl(opts.openDesignUrl));
  set("MEMEX_MEMORY_DIR", (opts.memoryDir ?? "").trim() || undefined);
  set("MEMEX_MODELS_DIR", (opts.modelsDir ?? "").trim() || undefined);
  set("MEMEX_DATA_DIR", (opts.dataDir ?? "").trim() || undefined);
  set("TOKEN_ENCRYPTION_KEY", (opts.tokenEncryptionKey ?? "").trim() || undefined);
  set("MEMEX_EMBEDDER", (opts.embedder ?? "").trim() || undefined);
  set("SESSION_SANDBOX_NETWORK", (opts.sessionSandboxNetwork ?? "").trim() || undefined);
  set("MEMEX_SANDBOX_CONFIG", (opts.sandboxConfig ?? "").trim() || undefined);
  // Both or neither: a judge address without a model (or the reverse) is not a judge.
  const judgeUrl = cleanUrl(opts.judgeUrl);
  const judgeModel = (opts.judgeModel ?? "").trim();
  if (judgeUrl && judgeModel) {
    set("MEMEX_JUDGE_URL", judgeUrl);
    set("MEMEX_JUDGE_MODEL", judgeModel);
    set("MEMEX_JUDGE_MODE", opts.judgeMode === "active" ? "active" : "shadow");
  }
  const servers = profile.externalMcpServers ?? [];
  if (servers.length) set("MEMEX_EXTERNAL_MCP_SERVERS", JSON.stringify(servers.filter(s => s.enabled)));
  return env;
}
