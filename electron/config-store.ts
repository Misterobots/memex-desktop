/**
 * Runtime configuration profiles (Routing).
 * Persisted as userData/config.json. LAN URLs are stored in plaintext, as before.
 * apiKey is the one secret-grade field here — it's encrypted at rest via Electron's
 * safeStorage (OS keychain-backed) and only ever held in plaintext in memory.
 */
import { join } from "path";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { randomUUID } from "crypto";
import { safeStorage } from "electron";
import { LOCAL_DEFAULT_PROFILE_ID, migrateLocalOnlyProfiles } from "./profile-migration";
import { normalizeEmbedder, type EmbedderSetting } from "./embedder-setting";
import {
  DEFAULT_OLLAMA_BASE_URL,
  deriveRoutingFromProfile,
  migrateToRouting,
  readRoutingBlock,
  validateRouting,
  type RoutingConfig,
  type RoutingIssue,
  type RoutingResult,
  type RoutingState,
  type RunStyle,
  type EngineConfig,
  type RouteTarget,
} from "./routing-config";

export type ProviderType = "internal" | "external";

export interface RuntimeProfile {
  id:           string;
  name:         string;
  providerType: ProviderType; // "internal" = trusted LAN host, "external" = 3rd-party API
  agentRuntime: string;
  mempalace:    string;
  ollama?:      string;
  /** Optional llama.cpp (`llama-server`) lane, which runs alongside Ollama rather
   * than instead of it. Superseded by the `engines` map in routing-config.ts, which
   * is what the registry reads now; kept because a persisted profile still carries
   * it, and it is the source the routing block is derived from on first load. */
  llamaCpp?:    string;
  /** Last model deliberately selected for this routing profile. Kept in step with
   * the picker by `ModelPickerPopover`; the routing table outranks it. */
  defaultModel?: string;
  /** What kind of thing `defaultModel` names, so the routing table knows when it is
   * not allowed to outrank it.
   *
   * `engine` (or absent, which is every profile written before D7) means a model on
   * one of the local lanes, so `routing.default` — which names an engine — is the
   * better-informed claim and wins on load. `gateway` means a model served by a
   * provider key the runtime holds, which no engine in the table can name: the
   * validator requires `routing.<slot>.engine` to be one of `engines`, so writing a
   * gateway id there would state that a local lane serves it. On such a pick the
   * profile's own `defaultModel` is the only honest record of the choice, and the
   * picker leaves the table alone. */
  defaultModelSource?: "engine" | "gateway";
  /** Optional local companion services configured by Local LLM setup. */
  localServices?: { openWebUi?: string; comfyUi?: string };
  apiKey?:      string;   // plaintext in memory/IPC; encrypted only in the persisted file
  /** User-configured local MCP tool servers. These are launched directly without a shell. */
  externalMcpServers?: ExternalMcpServer[];
  readonly?:    boolean; // seed profiles are read-only by convention (UI hint only)
}

export interface ExternalMcpServer {
  id: string;
  name: string;
  transport: "stdio" | "streamable-http";
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  enabled: boolean;
}

// Internal-only persisted shape — apiKey is base64 ciphertext on disk, never plaintext.
type PersistedMcpServer = Omit<ExternalMcpServer, "headers" | "env"> & {
  headers?: Record<string, string> | string;
  env?: Record<string, string> | string;
};
type PersistedProfile = Omit<RuntimeProfile, "apiKey" | "externalMcpServers"> & {
  apiKey?: string;
  externalMcpServers?: PersistedMcpServer[];
};

function encryptProfilesForDisk(profiles: RuntimeProfile[]): PersistedProfile[] {
  return profiles.map((p) => {
    const servers = p.externalMcpServers?.map(server => {
      const { headers, env, ...plain } = server;
      if (!headers && !env) return plain;
      // Never write credentials in plaintext, including when a later unrelated
      // config save happens while the OS secure store is unavailable.
      if (!safeStorage.isEncryptionAvailable()) return plain;
      return {
        ...plain,
        ...(headers ? { headers: `enc:${safeStorage.encryptString(JSON.stringify(headers)).toString("base64")}` } : {}),
        ...(env ? { env: `enc:${safeStorage.encryptString(JSON.stringify(env)).toString("base64")}` } : {}),
      };
    });
    const profile = { ...p, externalMcpServers: servers };
    if (!p.apiKey || !safeStorage.isEncryptionAvailable()) return profile;
    return { ...profile, apiKey: safeStorage.encryptString(p.apiKey).toString("base64") };
  });
}

// Profiles saved before Routing shipped won't have providerType on disk yet.
type LegacyPersistedProfile = Omit<PersistedProfile, "providerType"> & { providerType?: ProviderType };

function decryptProfilesFromDisk(profiles: LegacyPersistedProfile[]): RuntimeProfile[] {
  return profiles.map((p) => {
    const migrated: PersistedProfile = { providerType: "internal", ...p };
    const externalMcpServers = (migrated.externalMcpServers ?? []).map(server => {
      const restore = (value: unknown) => {
        if (typeof value !== "string" || !value.startsWith("enc:")) return value;
        if (!safeStorage.isEncryptionAvailable()) return undefined;
        try { return JSON.parse(safeStorage.decryptString(Buffer.from(value.slice(4), "base64"))); } catch { return undefined; }
      };
      return { ...server, headers: restore(server.headers), env: restore(server.env) } as ExternalMcpServer;
    });
    let result = { ...migrated, externalMcpServers } as RuntimeProfile;
    if (!migrated.apiKey || !safeStorage.isEncryptionAvailable()) return result;
    try { return { ...result, apiKey: safeStorage.decryptString(Buffer.from(migrated.apiKey, "base64")) }; }
    catch { result = { ...result, apiKey: undefined }; return result; }
  });
}

export interface ShortcutConfig {
  toggleQuick: string;  // global quick-entry window
  showWindow:  string;  // bring main window to front
  newChat:     string;  // new conversation
}

export interface UnrealEngineConfig {
  root: string;
  version: string;
  editorPath: string;
  commandPath: string;
}

/** Whether the app runs the Python harness itself (electron/harness-supervisor.ts), and with which interpreter. Off by
 * default: an existing setup that points at a harness elsewhere keeps working unchanged. */
export interface ManagedHarnessSettings {
  managed?: boolean;
  /** Embedder for the runtime's routing (electron/embedder-setting.ts). Absent means the bundled EmbeddingGemma 2. */
  embedder?: EmbedderSetting;
  /** Path to a Python that has the harness's packages; empty means the app's own runtime folder. */
  python?: string;
  /** Decision model that judges Code runs (the RL loop's verifier), served over `/v1/systemone`,
   * e.g. { url: "http://host:11434/v1/systemone", model: "nimble" }. Absent: the LLM verifier. */
  judge?: { url?: string; model?: string; mode?: "shadow" | "active" };
}

export interface AppConfig {
  activeProfileId:     string;
  profiles:            RuntimeProfile[];
  allowedExtensionIds: string[]; // Chrome extension IDs for the browser bridge
  unrealEngine?: UnrealEngineConfig;
  wizardComplete?:     boolean;
  /** Installer marker version whose required setup pass this user completed. */
  completedSetupMarkerVersion?: string;
  shortcuts?:          Partial<ShortcutConfig>;
  trayHintShown?:      boolean;
  /** D2 routing block — see electron/routing-config.ts for the schema and the
   * reason it is stored as three top-level keys. All optional: absent means the
   * effective table is derived from the active profile, so an install predating D2
   * routes on unchanged behaviour. */
  runStyle?: RunStyle;
  engines?:  Record<string, EngineConfig>;
  routing?:  Record<string, RouteTarget>;
  harness?:  ManagedHarnessSettings;
}

function defaultShortcuts(): ShortcutConfig {
  const mac = process.platform === "darwin";
  return {
    toggleQuick: mac ? "Option+Space"    : "Control+Shift+Space",
    showWindow:  mac ? "Command+Shift+M"  : "Control+Shift+M",
    newChat:     mac ? "Command+Shift+N"  : "Control+Shift+N",
  };
}

// Seed profiles — installed on first run if config.json doesn't exist. A network
// ("Home LAN") is not a seed: it is something guided setup finds and writes. Configs
// that already carry one keep it; `load()` only ever adds seeds that are missing.
// Memex Desktop is local-only: every install reaches the runtime its own user
// runs, so there is no hosted seed here. `migrateLocalOnlyProfiles` strips the
// retired "Memex Anywhere" profile from configs written before that decision.
const SEED_PROFILES: RuntimeProfile[] = [
  {
    id:           "localhost",
    name:         "Localhost",
    providerType: "internal",
    // Lovelace's WSL/Docker port relay listens on IPv6 loopback.  An explicit
    // address avoids Windows resolving localhost to an unusable IPv4 route.
    agentRuntime: "http://[::1]:8008",
    // No default memory service: an address would be a guess about someone's
    // network. Guided setup probes for one (electron/service-probe.ts) and the
    // memory-backed features report as unavailable until one is set.
    mempalace:    "",
    // Model availability for the picker is discovered against this address by
    // engine-registry.ts — the harness is no longer the authority on what models
    // exist. Inference *health* still derives from the harness node registry
    // (health.ts), which is the half of D1 not moved yet.
    ollama:       "http://[::1]:11434",
    defaultModel: "qwen3:14b",
    readonly:     true,
  },
];

// Desktop is local-first.  The active route on a fresh install is the harness on
// this machine; there is no hosted profile left to sign into.
const DEFAULT_ACTIVE = LOCAL_DEFAULT_PROFILE_ID;

/**
 * The config with a routing block, when it does not already carry one.
 * `migrateToRouting` is idempotent and copies unknown keys through, so this is safe
 * to call on every read; a stored block — even an unfinished one — is left as the
 * user wrote it and reported on by `validateRouting` instead.
 */
function withRouting<T extends AppConfig>(config: T): T {
  const routed = migrateToRouting(config as unknown as Record<string, unknown>);
  return routed.changed ? (routed.config as unknown as T) : config;
}

/** The stored block as the file has it, or null when it has never been written. */
function storedRouting(config: AppConfig): RoutingConfig | null {
  return readRoutingBlock(config as unknown as Record<string, unknown>);
}

/**
 * The three stored keys, passed to the validator un-coerced.
 *
 * `storedRouting` above yields a usable view and so stands in a default for a value
 * it cannot read; validating *that* would swallow a `"routing": "qwen3:8b"` line
 * without a word. This is the same object with nothing filled in, so every nonsense
 * value in the file reaches `validateRouting` and comes back as a path.
 */
function routingCandidate(config: AppConfig): Record<string, unknown> | null {
  if (config.engines === undefined) return null; // no block at all; the derived table is what gets validated
  return { runStyle: config.runStyle, engines: config.engines, routing: config.routing };
}

function reason(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class ConfigStore {
  private configPath: string;
  private config:     AppConfig;
  private pendingSetupMarkerVersion: string | null = null;
  /** Why the file on disk could not be read, when it could not. See `persist()`. */
  private fileError:  string | null = null;
  /** What is wrong with the stored routing block, as reported on load. Never repaired. */
  private routingIssues: RoutingIssue[] = [];

  constructor(userData: string) {
    this.configPath = join(userData, "config.json");
    this.config     = this.load();
    this.refreshRoutingIssues();
  }

  /** What is wrong with the routing, recomputed from the stored keys as written (or
   * from the derived table when the file declares none). */
  private refreshRoutingIssues(): void {
    this.routingIssues = validateRouting(routingCandidate(this.config) ?? this.getRouting());
  }

  private load(): AppConfig {
    if (!existsSync(this.configPath)) {
      // First run — there is nothing on disk to lose, so write the seeds.
      const config = withRouting({ activeProfileId: DEFAULT_ACTIVE, profiles: [...SEED_PROFILES], allowedExtensionIds: [] });
      this.persist(config);
      return config;
    }

    let raw: AppConfig;
    try {
      // A leading byte-order mark is not whitespace to JSON.parse, and both
      // PowerShell's `Set-Content -Encoding utf8` and Windows Notepad write one on
      // a file that was otherwise valid. Strip it here rather than treating a
      // hand-edit the user can read as corrupt — this config is meant to be edited.
      const text = readFileSync(this.configPath, "utf-8");
      raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as AppConfig;
    } catch (e) {
      return this.unreadable(`could not be parsed (${reason(e)})`);
    }

    try {
      raw.profiles = decryptProfilesFromDisk(raw.profiles as unknown as LegacyPersistedProfile[]);
      // Memex Anywhere was retired on 2026-09-24 (see profile-migration.ts).
      // Removing its seed is not enough: a config written while it existed
      // still carries the profile, so drop it on load and re-point the active
      // route if that profile was the one in use.
      const migrated = migrateLocalOnlyProfiles(raw.profiles, raw.activeProfileId);
      raw.profiles        = migrated.profiles;
      raw.activeProfileId = migrated.activeProfileId;
      // Ensure seed profiles are always present (add if missing from stored config)
      for (const seed of SEED_PROFILES) {
        if (!raw.profiles.find((p) => p.id === seed.id)) {
          raw.profiles.unshift(seed);
        }
      }
      // Repair the original localhost seed on existing installs. It pointed
      // to IPv4-only loopback and a memory service that is not local on this
      // workstation, so a working harness was displayed as three failures.
      const localhostSeed = SEED_PROFILES.find((p) => p.id === "localhost")!;
      const localhost = raw.profiles.find((p) => p.id === "localhost");
      const repairedSeed = !!(localhost && localhost.readonly && localhost.agentRuntime === "http://localhost:8008");
      if (repairedSeed) Object.assign(localhost, localhostSeed);

      // D2: a config written before the routing block existed gets one derived from
      // the profile that is active *after* the migrations above, so the engines it
      // names are the ones the route in use actually runs. Together with the seed
      // repair this is the only place a read writes, and it writes once.
      const routed = withRouting(raw);
      if (migrated.changed || repairedSeed || routed !== raw) this.persist(routed);
      return routed;
    } catch (e) {
      // The file parsed, but it is not a config this build can migrate (a missing
      // `profiles` array is the usual hand-edit). Same rule as a syntax error.
      return this.unreadable(`could not be read (${reason(e)})`);
    }
  }

  /**
   * A file that exists but cannot be read is left exactly as it is.
   *
   * The old shape of this method fell through to the first-run write, so a stray
   * comma in a hand-edit replaced the user's config with seeds — the file became
   * the thing that needed migrating, and the mistake that proved it was unreadable
   * was gone. An in-memory default keeps the app running; `fileError` disables every
   * further write for the session (see `persist()`) so a later unrelated save cannot
   * clobber it either, and the errors reach the renderer via `routing:get`.
   */
  private unreadable(reason: string): AppConfig {
    this.fileError = reason;
    return withRouting({ activeProfileId: DEFAULT_ACTIVE, profiles: [...SEED_PROFILES], allowedExtensionIds: [] });
  }

  private persist(config: AppConfig): void {
    if (this.fileError) return; // see unreadable(): never overwrite a file we could not read
    try {
      const toWrite = { ...config, profiles: encryptProfilesForDisk(config.profiles) };
      writeFileSync(this.configPath, JSON.stringify(toWrite, null, 2), "utf-8");
    } catch {}
  }

  private save(): void { this.persist(this.config); }

  getAll(): RuntimeProfile[] { return this.config.profiles; }

  /** Profiles returned to the renderer never include external MCP credentials. */
  getAllPublic(): RuntimeProfile[] { return this.config.profiles.map(p => this.publicProfile(p)); }

  private publicProfile(profile: RuntimeProfile): RuntimeProfile {
    return { ...profile, externalMcpServers: profile.externalMcpServers?.map(({ env: _env, headers: _headers, ...server }) => server) };
  }

  getActive(): RuntimeProfile {
    return (
      this.config.profiles.find((p) => p.id === this.config.activeProfileId) ??
      this.config.profiles[0]!
    );
  }

  getActivePublic(): RuntimeProfile { return this.publicProfile(this.getActive()); }

  getEffectiveActivePublic(): RuntimeProfile { return this.publicProfile(this.getEffectiveActive()); }

  getActiveId(): string { return this.config.activeProfileId; }

  getHarnessSettings(): ManagedHarnessSettings { return { ...(this.config.harness ?? {}) }; }

  setHarnessSettings(settings: ManagedHarnessSettings): void {
    const next = { ...(this.config.harness ?? {}), ...settings };
    // Whatever the source, only a usable embedder reaches config.json; the default is stored as absence.
    if ("embedder" in settings) {
      const embedder = normalizeEmbedder(settings.embedder);
      if (embedder.provider === "gemma") delete next.embedder; else next.embedder = embedder;
    }
    this.config = { ...this.config, harness: next };
    this.save();
  }

  getEmbedder(): EmbedderSetting { return normalizeEmbedder(this.config.harness?.embedder); }

  /** The decision-model judge, or undefined unless both its address and model are set. */
  getJudge(): { url: string; model: string; mode: "shadow" | "active" } | undefined {
    const url = (this.config.harness?.judge?.url ?? "").trim();
    const model = (this.config.harness?.judge?.model ?? "").trim();
    // Shadow unless explicitly made active: a new judge earns trust before it decides.
    const mode = this.config.harness?.judge?.mode === "active" ? "active" : "shadow";
    return url && model ? { url, model, mode } : undefined;
  }

  /**
   * The address of the harness this app is running itself, while it runs. It is held only in memory and layered over the
   * active profile when addresses are read (`getEffectiveActive`, `getUrls`): it is never written to config.json, so the
   * profile the user saved (perhaps a harness on another machine) is still there when the managed one is off.
   */
  private runtimeOverride: { agentRuntime: string; mempalace: string } | null = null;

  setRuntimeOverride(override: { agentRuntime: string; mempalace: string } | null): void { this.runtimeOverride = override; }

  /** The active profile as the rest of the app should address it: the saved profile, with the managed harness on top. */
  getEffectiveActive(): RuntimeProfile {
    const active = this.getActive();
    return this.runtimeOverride ? { ...active, agentRuntime: this.runtimeOverride.agentRuntime, mempalace: this.runtimeOverride.mempalace } : active;
  }

  setActive(id: string): boolean {
    if (!this.config.profiles.find((p) => p.id === id)) return false;
    this.config.activeProfileId = id;
    this.save();
    return true;
  }

  setExternalMcpServers(profileId: string, value: unknown): ExternalMcpServer[] {
    if (!Array.isArray(value) || value.length > 16) throw new Error("Add at most 16 MCP servers.");
    const ids = new Set<string>();
    const servers = value.map((entry, index): ExternalMcpServer => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`MCP server ${index + 1} is invalid.`);
      const item = entry as Record<string, unknown>;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const command = typeof item.command === "string" ? item.command.trim() : "";
      const transport = item.transport === "streamable-http" ? "streamable-http" : item.transport === "stdio" || item.transport === undefined ? "stdio" : null;
      if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id) || ids.has(id)) throw new Error(`MCP server ${index + 1} needs a unique, simple ID.`);
      if (!name || name.length > 80) throw new Error(`MCP server ${index + 1} needs a name up to 80 characters.`);
      if (!transport) throw new Error(`MCP server ${name} has an unsupported transport.`);
      if (transport === "stdio" && (!command || command.length > 512 || /[\r\n\0]/.test(command))) throw new Error(`MCP server ${index + 1} needs a valid executable command.`);
      const args = item.args ?? [];
      if (!Array.isArray(args) || args.length > 80 || args.some(a => typeof a !== "string" || a.length > 2048 || /[\r\n\0]/.test(a))) throw new Error(`MCP server ${name} arguments must be a list of up to 80 strings.`);
      const url = typeof item.url === "string" ? item.url.trim() : "";
      if (transport === "streamable-http") {
        let parsed: URL | null = null;
        try { parsed = new URL(url); } catch { /* validated below */ }
        if (!parsed || !["http:", "https:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash || url.length > 2048) {
          throw new Error(`MCP server ${name} needs a valid HTTP(S) endpoint. Put credentials in the headers field, not the URL.`);
        }
      }
      const cleanSecrets = (v: unknown, label: string) => {
        if (v === undefined) return undefined;
        if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${label} must be a string map.`);
        const pairs = Object.entries(v as Record<string, unknown>);
        if (pairs.length > 32 || pairs.some(([k, val]) => !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(k) || typeof val !== "string" || val.length > 4096 || /[\r\n\0]/.test(val))) throw new Error(`${label} has an invalid key or value.`);
        return Object.fromEntries(pairs as Array<[string, string]>);
      };
      if (typeof item.enabled !== "boolean") throw new Error(`MCP server ${name} must have an enabled state.`);
      ids.add(id);
      const previous = this.config.profiles.find(p => p.id === profileId)?.externalMcpServers?.find(s => s.id === id);
      const headers = cleanSecrets(item.headers ?? previous?.headers, `${name} headers`);
      const env = cleanSecrets(item.env ?? previous?.env, `${name} environment`);
      if ((headers || env) && !safeStorage.isEncryptionAvailable()) throw new Error(`Secure storage is unavailable; ${name} credentials were not saved.`);
      return { id, name, transport, ...(command ? { command } : {}), args: args as string[], ...(url ? { url } : {}), ...(headers ? { headers } : {}), ...(env ? { env } : {}), enabled: item.enabled };
    });
    const index = this.config.profiles.findIndex(p => p.id === profileId);
    if (index < 0) throw new Error("The selected profile no longer exists.");
    this.config.profiles[index] = { ...this.config.profiles[index]!, externalMcpServers: servers };
    this.save();
    return servers.map(({ headers: _headers, env: _env, ...server }) => server);
  }

  saveProfile(profile: RuntimeProfile): RuntimeProfile {
    if (!profile.id) profile = { ...profile, id: randomUUID() };
    if (!profile.providerType) profile = { ...profile, providerType: "internal" };
    const idx = this.config.profiles.findIndex((p) => p.id === profile.id);
    if (idx >= 0) {
      const previous = this.config.profiles[idx]!;
      const currentServers = new Map((previous.externalMcpServers ?? []).map(server => [server.id, server]));
      profile = {
        ...profile,
        externalMcpServers: (profile.externalMcpServers ?? previous.externalMcpServers)?.map(server => {
          const saved = currentServers.get(server.id);
          return { ...server, ...(server.env ? {} : saved?.env ? { env: saved.env } : {}), ...(server.headers ? {} : saved?.headers ? { headers: saved.headers } : {}) };
        }),
      };
      this.config.profiles[idx] = profile;
    } else {
      this.config.profiles.push(profile);
    }
    this.save();
    return this.publicProfile(profile);
  }

  deleteProfile(id: string): boolean {
    const seed = SEED_PROFILES.find((s) => s.id === id);
    if (seed) return false; // cannot delete seed profiles
    const before = this.config.profiles.length;
    this.config.profiles = this.config.profiles.filter((p) => p.id !== id);
    if (this.config.activeProfileId === id) {
      this.config.activeProfileId = this.config.profiles[0]?.id ?? DEFAULT_ACTIVE;
    }
    this.save();
    return this.config.profiles.length < before;
  }

  // Extension IDs for the browser bridge
  getAllowedExtensionIds(): string[] { return this.config.allowedExtensionIds ?? []; }
  setAllowedExtensionIds(ids: string[]): void {
    this.config.allowedExtensionIds = ids.filter((id) => /^[a-z]{32}$/.test(id)); // Chrome IDs are 32 lowercase letters
    this.save();
  }

  // Setup wizard completion
  getWizardComplete(): boolean { return this.config.wizardComplete ?? false; }
  hasCompletedSetupForMarker(version: string): boolean {
    return this.config.wizardComplete === true && this.config.completedSetupMarkerVersion === version;
  }
  requireWizardForMarker(version: string): boolean {
    if (this.hasCompletedSetupForMarker(version)) return false;
    // An upgrade over a finished setup is not a new install. The installer writes its
    // version into the marker every time, so treating each version as unset reopened
    // the wizard after every update, and finishing it again re-saved the local profile,
    // rewrote routing.default and restarted the runtime: the user's provider and model
    // choices looked lost. Record the new version and keep everything as it was.
    if (this.config.wizardComplete === true) {
      this.config.completedSetupMarkerVersion = version;
      this.save();
      return false;
    }
    this.pendingSetupMarkerVersion = version;
    this.requireWizard();
    return true;
  }
  setWizardComplete(): void {
    this.config.wizardComplete = true;
    if (this.pendingSetupMarkerVersion) {
      this.config.completedSetupMarkerVersion = this.pendingSetupMarkerVersion;
      this.pendingSetupMarkerVersion = null;
    }
    this.save();
  }
  requireWizard(): void        { this.config.wizardComplete = false; this.save(); }

  // One-time "still running in the tray" notification, shown the first time
  // the window is closed-to-tray rather than quit.
  getTrayHintShown(): boolean { return this.config.trayHintShown ?? false; }
  setTrayHintShown(): void    { this.config.trayHintShown = true; this.save(); }

  // Global keyboard shortcuts (merged over platform defaults)
  getShortcuts(): ShortcutConfig {
    return { ...defaultShortcuts(), ...(this.config.shortcuts ?? {}) };
  }
  setShortcuts(sc: Partial<ShortcutConfig>): ShortcutConfig {
    this.config.shortcuts = { ...this.getShortcuts(), ...sc };
    this.save();
    return this.getShortcuts();
  }

  getUnrealEngine(): UnrealEngineConfig | null { return this.config.unrealEngine ?? null; }
  setUnrealEngine(engine: UnrealEngineConfig): UnrealEngineConfig {
    this.config.unrealEngine = engine;
    this.save();
    return engine;
  }

  // ── Routing table (D2) ────────────────────────────────────────────────────

  /** The effective table: what the file declares, or what the active profile
   * implies when the file declares nothing yet. Never validated-then-repaired — an
   * invalid stored block comes back as it was written, with `getRoutingErrors()`
   * saying what is wrong, because the user's file is the source of truth and a
   * "helpful" fix here is what they would then never find out about. */
  getRouting(): RoutingConfig {
    return storedRouting(this.config) ?? deriveRoutingFromProfile(this.getActive());
  }

  /** Everything wrong with the routing, in one pass, each with a path. A file that
   * could not be read at all is reported here too — it is the same hand-edit, only
   * further from being a routing table. */
  getRoutingErrors(): RoutingIssue[] {
    if (this.fileError) {
      return [{
        path: "config.json",
        message: `config.json ${this.fileError}. It was left untouched and will not be written this session — repair it and restart.`,
      }];
    }
    return this.routingIssues;
  }

  /** The stored block and its problems together, which is what the renderer needs:
   * a table it can resolve against plus a reason to say it is not trustworthy. */
  getRoutingState(): RoutingState {
    return { routing: this.getRouting(), errors: this.getRoutingErrors() };
  }

  /**
   * Persist a routing table, or refuse.
   *
   * Rejection is the whole point: an invalid table writes nothing at all — not an
   * empty one, not a partial one — so the file keeps the routing that was working
   * before the edit. `validateRouting` reports every problem in one pass, which is
   * also what makes the file worth hand-editing.
   */
  saveRouting(next: unknown): RoutingResult {
    const current = this.getRouting();
    if (this.fileError) {
      return {
        ok: false,
        routing: current,
        issues: this.getRoutingErrors(),
      };
    }
    const issues = validateRouting(next);
    if (issues.length) return { ok: false, routing: current, issues };

    const block = next as RoutingConfig;
    this.config.runStyle = block.runStyle;
    this.config.engines  = block.engines;
    this.config.routing  = block.routing;
    this.save();
    this.refreshRoutingIssues();
    return { ok: true, routing: this.getRouting(), issues: [] };
  }

  /** Convenience: URLs for the active profile (used in main.ts) */
  getUrls(): { agentRuntime: string; mempalace: string; ollama: string } {
    const p = this.getEffectiveActive();
    return {
      agentRuntime: p.agentRuntime,
      mempalace:    p.mempalace,
      ollama:       p.ollama ?? DEFAULT_OLLAMA_BASE_URL,
    };
  }
}
