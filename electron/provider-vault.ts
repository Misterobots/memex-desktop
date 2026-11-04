/**
 * provider-vault.ts — the app's own store of third-party provider credentials, and
 * the importer that reads each provider's live model list with them.
 *
 * Why this exists. `provider-keys.ts` talks to the *runtime's* key store, so a provider
 * could only be added while the active profile's runtime was reachable, current and
 * writable. Credentials belong to the user, not to a profile: adding OpenRouter, NIM,
 * OpenAI or Anthropic must work with the runtime down, stale or read-only, the way it
 * does in every other tool with a "import models" screen.
 *
 * Rules this module keeps.
 *
 * **The key is encrypted at rest and never returned.** Entries are written with the
 * OS-keychain-backed cipher the caller injects (Electron `safeStorage`). If no cipher
 * is available the save is refused — a plaintext fallback would quietly turn
 * "encrypted" into a claim nothing checks. `list` returns names, labels and selections,
 * never a key.
 *
 * **Import reads the provider, not the runtime.** `importModels` calls the provider's
 * own `/models` endpoint with the stored key, so what the user is offered is what the
 * provider actually serves today. A rejected key (401/403) is reported as that, not as
 * an empty list.
 *
 * **Sync is a courtesy, not a dependency.** When a runtime is reachable the vault
 * pushes keys and selections to it so existing dispatch keeps working. Its failure
 * leaves the vault intact and is reported per provider.
 */

import type { FetchLike } from "./engine-registry";
import { connectProvider, setProviderSelection, type ProviderModel } from "./provider-keys";

/** How the endpoint is spoken to. `cli` is a locally installed, locally signed-in tool. */
export type Adapter = "chat_completions" | "responses" | "anthropic_messages" | "gemini" | "cli";

export interface ImportSource {
  id: string;
  label: string;
  /** `api` takes a key and reads a live model list; `tool` is detected on this machine
   * and keeps its own sign-in — the app never sees or stores a credential for it. */
  kind: "api" | "tool";
  adapter: Adapter;
  /** Executable name for a `tool` source. */
  command?: string;
  /** Fixed API root. A `custom` source takes it from the user instead. */
  baseUrl: string;
  /** Provider id the runtime uses for the same service, when it has one. */
  runtimeId?: string;
  auth: "bearer" | "x-api-key" | "x-goog-api-key";
  modelsPath: string;
  /** An endpoint that answers only for a valid key. Needed where `modelsPath` is public
   * (OpenRouter serves its catalogue to anyone), or an import would accept any string. */
  verifyPath?: string;
  note?: string;
}

/** Key shapes that identify their issuer. Order matters: the specific `sk-` prefixes are
 * tried before OpenAI's bare `sk-`. A key matching none of them is not judged by shape. */
const KEY_ISSUERS: readonly { prefix: RegExp; sourceId: string }[] = [
  { prefix: /^sk-or-/, sourceId: "openrouter" },
  { prefix: /^sk-ant-/, sourceId: "anthropic" },
  { prefix: /^nvapi-/, sourceId: "nvidia" },
  { prefix: /^AIza/, sourceId: "google" },
  { prefix: /^sk-/, sourceId: "openai" },
];

/** The source that issued `key`, judged by its prefix, or null when the shape says nothing. */
export function keyIssuer(key: string): string | null {
  const k = key.trim();
  return KEY_ISSUERS.find((i) => i.prefix.test(k))?.sourceId ?? null;
}

export const IMPORT_SOURCES: readonly ImportSource[] = [
  { id: "openrouter", label: "OpenRouter", kind: "api", adapter: "chat_completions", baseUrl: "https://openrouter.ai/api/v1", runtimeId: "openrouter", auth: "bearer", modelsPath: "/models", verifyPath: "/key" },
  { id: "nvidia", label: "NVIDIA NIM", kind: "api", adapter: "chat_completions", baseUrl: "https://integrate.api.nvidia.com/v1", runtimeId: "nvidia", auth: "bearer", modelsPath: "/models" },
  { id: "openai", label: "OpenAI", kind: "api", adapter: "responses", baseUrl: "https://api.openai.com/v1", auth: "bearer", modelsPath: "/models" },
  { id: "anthropic", label: "Anthropic (Claude)", kind: "api", adapter: "anthropic_messages", baseUrl: "https://api.anthropic.com/v1", runtimeId: "anthropic", auth: "x-api-key", modelsPath: "/models?limit=1000" },
  { id: "google", label: "Google (Gemini)", kind: "api", adapter: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", runtimeId: "google", auth: "x-goog-api-key", modelsPath: "/models?pageSize=1000" },
  { id: "custom", label: "Other OpenAI-compatible", kind: "api", adapter: "chat_completions", baseUrl: "", auth: "bearer", modelsPath: "/models", note: "Any endpoint that serves GET /models (Together, Groq, vLLM, LM Studio…)." },
  { id: "claude-code", label: "Claude Code (CLI or desktop)", kind: "tool", adapter: "cli", command: "claude", baseUrl: "", auth: "bearer", modelsPath: "", note: "Uses your existing Claude Code sign-in. No key is stored." },
  { id: "codex", label: "OpenAI Codex (CLI or desktop)", kind: "tool", adapter: "cli", command: "codex", baseUrl: "", auth: "bearer", modelsPath: "", note: "Uses your existing Codex sign-in. No key is stored." },
];

/** Models a tool is addressed by. Claude Code takes aliases that always point at the
 * current model of that tier; Codex takes whatever its own config names. */
const CLAUDE_CODE_MODELS: ProviderModel[] = [
  { id: "default", label: "Default (as Claude Code is configured)", context: 0 },
  { id: "opus", label: "Opus (latest)", context: 0 },
  { id: "sonnet", label: "Sonnet (latest)", context: 0 },
  { id: "haiku", label: "Haiku (latest)", context: 0 },
];

/** The `model = "..."` a Codex config.toml names, if any. Top-level key only. */
export function codexConfiguredModel(toml: string | null): string | null {
  if (!toml) return null;
  for (const line of toml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break; // first table ends the top level
    const m = /^\s*model\s*=\s*"([^"]+)"/.exec(line);
    if (m) return m[1];
  }
  return null;
}

export interface ToolProbe {
  /** Resolve the executable and return its `--version` output; null when absent. */
  version(command: string): Promise<string | null>;
  readCodexConfig(): string | null;
}

export async function detectTool(source: ImportSource, probe: ToolProbe): Promise<ImportResult> {
  if (source.kind !== "tool" || !source.command) return { ok: false, detail: "Not a tool source.", models: [] };
  const version = await probe.version(source.command);
  if (!version) return { ok: false, detail: `${source.label} was not found on this machine.`, models: [] };
  let models: ProviderModel[];
  if (source.id === "claude-code") {
    models = CLAUDE_CODE_MODELS;
  } else {
    const configured = codexConfiguredModel(probe.readCodexConfig());
    models = [{ id: "default", label: "Default (as Codex is configured)", context: 0 },
      ...(configured ? [{ id: configured, label: configured, context: 0 }] : [])];
  }
  return { ok: true, detail: `${source.label} ${version.trim().slice(0, 60)} found.`, models };
}

export function importSource(id: string): ImportSource | undefined {
  return IMPORT_SOURCES.find((s) => s.id === id);
}

const str = (v: unknown, max = 200): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Turn a provider's `/models` payload into the picker's model rows. Anything that is
 * not recognisably a model is dropped; an unrecognised payload yields no rows. */
export function parseImportedModels(sourceId: string, payload: unknown): ProviderModel[] {
  const root = payload as Record<string, unknown> | null;
  if (!root || typeof root !== "object") return [];
  const out: ProviderModel[] = [];
  const seen = new Set<string>();
  const push = (id: string, label: string, context: number) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, label: label || id, context });
  };
  if (sourceId === "google" && Array.isArray(root.models)) {
    for (const m of root.models as Record<string, unknown>[]) {
      const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : null;
      if (methods && !methods.includes("generateContent")) continue; // embeddings etc.
      push(str(m?.name).replace(/^models\//, ""), str(m?.displayName), num(m?.inputTokenLimit));
    }
    return out;
  }
  if (Array.isArray(root.data)) {
    for (const m of root.data as Record<string, unknown>[]) {
      push(str(m?.id), str(m?.display_name) || str(m?.name), num(m?.context_length) || num(m?.context_window));
    }
  }
  return out;
}

export interface ImportResult {
  ok: boolean;
  detail: string;
  models: ProviderModel[];
}

function resolveBase(source: ImportSource, customBase?: string): string | null {
  const base = (source.id === "custom" ? customBase ?? "" : source.baseUrl).trim().replace(/\/+$/, "");
  try {
    const u = new URL(base);
    return u.protocol === "https:" || u.protocol === "http:" ? base : null;
  } catch {
    return null;
  }
}

function authHeaders(source: ImportSource, key: string): Record<string, string> {
  switch (source.auth) {
    case "x-api-key": return { "x-api-key": key, "anthropic-version": "2023-06-01" };
    case "x-goog-api-key": return { "x-goog-api-key": key };
    default: return { Authorization: `Bearer ${key}` };
  }
}

/** Read a provider's live model list with a key. The key goes only to the provider's
 * own host (or the user's chosen custom endpoint) and is never echoed in `detail`. */
export async function importModels(
  source: ImportSource,
  apiKey: string,
  customBase?: string,
  fetchFn: FetchLike = fetch,
): Promise<ImportResult> {
  const key = (apiKey || "").trim();
  if (!key) return { ok: false, detail: "No API key was given.", models: [] };
  const base = resolveBase(source, customBase);
  if (!base) return { ok: false, detail: "That endpoint is not a valid http(s) address.", models: [] };
  // A custom endpoint may front any vendor's keys, so only named providers are checked.
  const issuer = source.id === "custom" ? null : keyIssuer(key);
  if (issuer && issuer !== source.id) {
    const owner = importSource(issuer)?.label ?? issuer;
    return { ok: false, detail: `That looks like a ${owner} key, not a ${source.label} key. Choose ${owner} as the provider, or paste your ${source.label} key.`, models: [] };
  }
  try {
    if (source.verifyPath) {
      const check = await fetchFn(`${base}${source.verifyPath}`, {
        headers: authHeaders(source, key),
        signal: AbortSignal.timeout(20000),
      });
      if (check.status === 401 || check.status === 403) {
        return { ok: false, detail: `${source.label} rejected the key (${check.status}).`, models: [] };
      }
      if (!check.ok) return { ok: false, detail: `${source.label} answered ${check.status} when checking the key.`, models: [] };
    }
    const response = await fetchFn(`${base}${source.modelsPath}`, {
      headers: authHeaders(source, key),
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, detail: `${source.label} rejected the key (${response.status}).`, models: [] };
    }
    if (!response.ok) return { ok: false, detail: `${source.label} answered ${response.status} for its model list.`, models: [] };
    const models = parseImportedModels(source.id, await response.json());
    if (models.length === 0) return { ok: false, detail: `${source.label} returned no models.`, models: [] };
    return { ok: true, detail: `${models.length} models available from ${source.label}.`, models };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `Could not reach ${source.label}: ${str(detail)}`, models: [] };
  }
}

// ── Storage ───────────────────────────────────────────────────────────────────

export interface Cipher {
  isAvailable(): boolean;
  encrypt(plain: string): string;
  decrypt(blob: string): string;
}

export interface VaultFile {
  read(): string | null;
  write(text: string): void;
}

interface StoredEntry {
  id: string;
  label: string;
  baseUrl: string;
  adapter: Adapter;
  kind: "api" | "tool";
  key: string; // cipher output; empty for a tool, which keeps its own sign-in
  models: ProviderModel[];
  selected: string[];
  importedAt: string;
}

export interface VaultEntryView {
  id: string;
  adapter: Adapter;
  kind: "api" | "tool";
  label: string;
  baseUrl: string;
  models: ProviderModel[];
  selected: string[];
  importedAt: string;
  /** False when a stored key no longer decrypts — the OS-held encryption key for this
   * app's data changed after it was saved. Unrecoverable; the user has to paste it again,
   * and saying so beats a sync that fails with no visible cause. Always true for a tool. */
  keyReadable: boolean;
}

export class ProviderVault {
  constructor(private readonly file: VaultFile, private readonly cipher: Cipher) {}

  private load(): StoredEntry[] {
    try {
      const raw = this.file.read();
      const parsed = raw ? (JSON.parse(raw) as { entries?: unknown }) : null;
      return Array.isArray(parsed?.entries) ? (parsed!.entries as StoredEntry[]) : [];
    } catch {
      return [];
    }
  }

  private save(entries: StoredEntry[]): void {
    this.file.write(JSON.stringify({ version: 1, entries }));
  }

  list(): VaultEntryView[] {
    return this.load().map(({ key, ...view }) => ({ ...view, keyReadable: !key || this.readable(key) }));
  }

  private readable(blob: string): boolean {
    if (!this.cipher.isAvailable()) return false;
    try { this.cipher.decrypt(blob); return true; } catch { return false; }
  }

  /** Store (or replace) a provider's key together with the models just imported.
   * Selection is kept across a re-import, minus ids the provider no longer serves. */
  put(source: ImportSource, apiKey: string, models: ProviderModel[], customBase?: string, label?: string): ConnectOutcome {
    const isTool = source.kind === "tool";
    if (!isTool && !this.cipher.isAvailable()) {
      return { ok: false, detail: "OS-level encryption is unavailable, so the key was not saved." };
    }
    const entries = this.load();
    const previous = entries.find((e) => e.id === source.id);
    const ids = new Set(models.map((m) => m.id));
    const entry: StoredEntry = {
      id: source.id,
      label: str(label, 120) || source.label,
      baseUrl: source.id === "custom" ? (customBase ?? "").trim() : source.baseUrl,
      adapter: source.adapter,
      kind: source.kind,
      key: isTool ? "" : this.cipher.encrypt(apiKey.trim()),
      models,
      selected: (previous?.selected ?? []).filter((id) => ids.has(id)),
      importedAt: new Date().toISOString(),
    };
    this.save([...entries.filter((e) => e.id !== source.id), entry]);
    return { ok: true, detail: `${entry.label} saved.` };
  }

  select(id: string, selected: string[]): VaultEntryView | null {
    const entries = this.load();
    const entry = entries.find((e) => e.id === id);
    if (!entry) return null;
    const known = new Set(entry.models.map((m) => m.id));
    entry.selected = [...new Set(selected.map((s) => s.trim()).filter((s) => known.has(s)))].sort();
    this.save(entries);
    const { key, ...view } = entry;
    return { ...view, keyReadable: !key || this.readable(key) };
  }

  remove(id: string): boolean {
    const entries = this.load();
    const next = entries.filter((e) => e.id !== id);
    if (next.length === entries.length) return false;
    this.save(next);
    return true;
  }

  /** Main-process only: the decrypted key, for a refresh or a sync. */
  keyFor(id: string): string | null {
    const entry = this.load().find((e) => e.id === id);
    if (!entry || !entry.key || !this.cipher.isAvailable()) return null;
    try {
      return this.cipher.decrypt(entry.key);
    } catch {
      return null;
    }
  }
}

export interface ConnectOutcome {
  ok: boolean;
  detail: string;
}

export interface SyncRow {
  id: string;
  ok: boolean;
  detail: string;
}

/** The endpoint the runtime should dispatch a non-catalogue provider through. OpenAI is
 * described by its Responses API, which the runtime cannot speak yet; it also serves
 * Chat Completions for most models, so that is what the runtime is told to use. */
export function runtimeEndpoint(entry: Pick<VaultEntryView, "adapter" | "baseUrl">): { adapter: string; baseUrl: string } {
  return {
    adapter: entry.adapter === "responses" ? "chat_completions" : entry.adapter,
    baseUrl: entry.baseUrl.replace(/\/+$/, ""),
  };
}

/** Push every vault provider the runtime also supports to the active runtime. The
 * vault is untouched either way; rows say what the runtime did. */
export async function syncVaultToRuntime(
  vault: ProviderVault,
  agentRuntimeUrl: string,
  uid: string,
  fetchFn: FetchLike = fetch,
): Promise<SyncRow[]> {
  const rows: SyncRow[] = [];
  for (const entry of vault.list()) {
    if (entry.kind === "tool") {
      rows.push({ id: entry.id, ok: true, detail: "Launched locally with its own sign-in; nothing to sync." });
      continue;
    }
    // A catalogue provider is sent by its runtime id and the runtime's own endpoint;
    // any other is sent with the endpoint the importer recorded, so the runtime
    // dispatches it by adapter rather than refusing it as unknown.
    const runtimeId = importSource(entry.id)?.runtimeId ?? entry.id;
    const endpoint = importSource(entry.id)?.runtimeId ? undefined : runtimeEndpoint(entry);
    const key = vault.keyFor(entry.id);
    if (!key) {
      rows.push({ id: entry.id, ok: false, detail: "The saved key can no longer be decrypted; paste it again in Model providers." });
      continue;
    }
    const connected = await connectProvider(agentRuntimeUrl, uid, runtimeId, key, entry.label, fetchFn, endpoint);
    if (!connected.ok) {
      rows.push({ id: entry.id, ok: false, detail: connected.detail });
      continue;
    }
    const chosen = await setProviderSelection(agentRuntimeUrl, uid, runtimeId, entry.selected, fetchFn);
    rows.push({ id: entry.id, ok: chosen.ok, detail: chosen.detail });
  }
  return rows;
}
