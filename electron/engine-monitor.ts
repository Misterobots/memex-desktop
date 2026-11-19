/**
 * The engine registry after setup: re-runs discovery at launch, then every minute and
 * on demand, so the app's idea of "which engines exist and which answer" does not
 * freeze at whatever setup saw.
 *
 * - Cheap probes only (`/api/tags`, `/health`). Nothing here loads a model; models
 *   load on use, and "Preload into VRAM" stays the only up-front load.
 * - Merges, never deletes: engines the user configured are kept as written. Additions
 *   are (a) a discovered local engine nobody had saved yet and (b) a managed GPU
 *   lane's current published port, written back onto the lane's saved entry.
 * - Policy: an Ollama engine that is neither on this machine nor `allowRemote: true`
 *   is listed as not allowed and is never probed. Discovery results on another
 *   machine are never added.
 * - Everything environmental (config, lanes, discovery, fetch) is injected, so the
 *   whole module is exercised without Electron or a network.
 */
import type { EngineDiscovery } from "./engine-discovery";
import { DEFAULT_ENGINE_IDS, type EngineConfig, type RoutingConfig } from "./routing-config";
import { engineAllowed, engineLabel, type EngineSnapshot, type EngineStatus } from "./engine-status";
import type { FetchLike } from "./engine-registry";
import type { GpuLane } from "./gpu-lanes";

export const ENGINE_REFRESH_INTERVAL_MS = 60_000;
const PROBE_TIMEOUT_MS = 2_500;
export const PROFILE_ENGINE_ID = "profile-ollama";

export interface EngineMonitorDeps {
  getRouting: () => RoutingConfig;
  saveRouting: (next: RoutingConfig) => { ok: boolean };
  /** The active profile's single Ollama URL (may be empty). */
  profileOllamaUrl: () => string;
  localAddresses: () => Promise<string[]>;
  listLanes: () => Promise<GpuLane[]>;
  discover: () => Promise<EngineDiscovery[]>;
  fetchFn?: FetchLike;
  /** Called after every refresh; `routingChanged` is true when the saved engines were updated. */
  onChange?: (snapshot: EngineSnapshot, routingChanged: boolean) => void;
  now?: () => Date;
}

/** loopback:11434, so `localhost`, `127.0.0.1` and `[::1]` on one port are one engine. */
function endpointKey(url: string | undefined): string {
  try {
    const u = new URL((url ?? "").trim());
    const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    const loop = host === "localhost" || host === "::1" || host === "0.0.0.0" || host.startsWith("127.") || host === "host.docker.internal";
    return `${loop ? "loopback" : host}:${port}`;
  } catch { return `invalid:${url ?? ""}`; }
}

export class EngineMonitor {
  private snap: EngineSnapshot | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inflight: Promise<EngineSnapshot> | null = null;
  private readonly lastSeen = new Map<string, string>();

  constructor(private readonly deps: EngineMonitorDeps) {}

  /** Refresh now, then every `intervalMs`. Safe to call twice. */
  start(intervalMs = ENGINE_REFRESH_INTERVAL_MS): void {
    this.stop();
    void this.refresh().catch(() => undefined);
    this.timer = setInterval(() => { void this.refresh().catch(() => undefined); }, intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  snapshot(): EngineSnapshot | null { return this.snap; }

  /** The last snapshot when it is younger than `maxAgeMs`, otherwise a fresh one. */
  async ensureFresh(maxAgeMs: number): Promise<EngineSnapshot> {
    const now = (this.deps.now?.() ?? new Date()).getTime();
    if (this.snap && now - Date.parse(this.snap.checkedAt) < maxAgeMs) return this.snap;
    return this.refresh();
  }

  /** Probe everything now. Concurrent callers share one pass. */
  refresh(): Promise<EngineSnapshot> {
    this.inflight ??= this.run().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async run(): Promise<EngineSnapshot> {
    const { deps } = this;
    const fetchFn = deps.fetchFn ?? fetch;
    const nowIso = (deps.now?.() ?? new Date()).toISOString();
    const local = await deps.localAddresses().catch(() => [] as string[]);
    const routing = deps.getRouting();
    const engines: Record<string, EngineConfig> = { ...routing.engines };
    const origin: Record<string, EngineStatus["source"]> = {};
    for (const [id, e] of Object.entries(engines)) origin[id] = e.managedGpuLane === true ? "lane" : "configured";
    let changed = false;

    // 1. Managed GPU lanes: keep each saved lane's address on its CURRENT published port.
    const lanes = await deps.listLanes().catch(() => [] as GpuLane[]);
    const extra: Array<{ id: string; engine: EngineConfig; source: EngineStatus["source"] }> = [];
    for (const lane of lanes) {
      if (lane.state !== "running" || !lane.baseUrl) continue;
      const saved = Object.entries(engines).find(([, e]) => e.gpuUuid?.toLowerCase() === lane.gpuUuid.toLowerCase());
      if (saved) {
        const [id, engine] = saved;
        if (engine.baseUrl !== lane.baseUrl) {
          let runtimeBaseUrl = engine.runtimeBaseUrl;
          try { if (runtimeBaseUrl) { const u = new URL(runtimeBaseUrl); u.port = new URL(lane.baseUrl).port; runtimeBaseUrl = u.origin; } } catch { /* keep saved */ }
          engines[id] = { ...engine, baseUrl: lane.baseUrl, ...(runtimeBaseUrl ? { runtimeBaseUrl } : {}) };
          changed = true;
        }
      } else if (lane.enforcedGpuUuid) {
        // Running lane that is not in the saved table: visible to health, never saved
        // (a lane route needs the runtime-facing address only its Start action knows).
        extra.push({
          id: lane.engineId, source: "lane",
          engine: { kind: "ollama", baseUrl: lane.baseUrl, label: `${lane.gpuName} · GPU lane`, gpuUuid: lane.gpuUuid, managedGpuLane: true },
        });
      }
    }

    // 2. Discovery: a LOCAL engine nobody saved yet is added. Another machine's never is.
    const known = () => new Set([...Object.values(engines), ...extra.map((x) => x.engine)].map((e) => `${e.kind}|${endpointKey(e.baseUrl)}`));
    const found = await deps.discover().catch(() => [] as EngineDiscovery[]);
    for (const d of found) {
      if (!d.running || !d.baseUrl) continue;
      if (d.kind === "ollama" && !engineAllowed({ kind: "ollama", baseUrl: d.baseUrl }, local)) continue;
      if (known().has(`${d.kind}|${endpointKey(d.baseUrl)}`)) continue;
      const base = DEFAULT_ENGINE_IDS[d.kind];
      let id = base;
      if (id in engines || extra.some((x) => x.id === id)) {
        const port = (() => { try { return new URL(d.baseUrl!).port; } catch { return ""; } })();
        id = `${base}-${port || "found"}`;
        for (let n = 2; id in engines; n += 1) id = `${base}-${port || "found"}-${n}`;
      }
      engines[id] = { kind: d.kind, baseUrl: d.baseUrl, label: d.kind === "ollama" ? "Ollama" : "llama.cpp" };
      origin[id] = "discovered";
      changed = true;
    }

    // 3. The profile's own Ollama URL is one engine among the others (status-only).
    const profileUrl = deps.profileOllamaUrl().trim().replace(/\/+$/, "");
    if (profileUrl && !known().has(`ollama|${endpointKey(profileUrl)}`)) {
      extra.push({ id: PROFILE_ENGINE_ID, source: "profile", engine: { kind: "ollama", baseUrl: profileUrl, label: "Ollama (profile address)" } });
    }

    // Persist additions / lane ports; the user's own entries are carried through untouched.
    let routingChanged = false;
    if (changed) {
      routingChanged = deps.saveRouting({ ...routing, engines }).ok;
      // A refused save leaves the table as it was: report what is saved, not what we wished.
      if (!routingChanged) for (const id of Object.keys(engines)) if (!(id in routing.engines)) { delete engines[id]; }
    }
    const effective = routingChanged ? deps.getRouting().engines : routing.engines;

    // 4. Probe, honouring policy: a disallowed engine is listed and never contacted.
    const items = [
      ...Object.entries(effective).map(([id, engine]) => ({ id, engine, source: origin[id] ?? (engine.managedGpuLane === true ? "lane" as const : "configured" as const) })),
      ...extra,
    ];
    const statuses = await Promise.all(items.map(async ({ id, engine, source }): Promise<EngineStatus> => {
      const allowed = engineAllowed(engine, local);
      const reachable = allowed && await probe(fetchFn, engine);
      if (reachable) this.lastSeen.set(id, nowIso);
      const seen = this.lastSeen.get(id);
      return {
        id, label: engineLabel(id, engine), kind: engine.kind, baseUrl: engine.baseUrl, source,
        allowed, reachable, checkedAt: nowIso,
        ...(seen ? { lastSeen: seen } : {}),
        ...(engine.managedGpuLane === true ? { managedGpuLane: true } : {}),
      };
    }));

    this.snap = { engines: statuses, checkedAt: nowIso };
    try { deps.onChange?.(this.snap, routingChanged); } catch { /* a listener must not break the loop */ }
    return this.snap;
  }
}

async function probe(fetchFn: FetchLike, engine: EngineConfig): Promise<boolean> {
  const base = engine.baseUrl.replace(/\/+$/, "");
  try {
    const res = await fetchFn(`${base}${engine.kind === "ollama" ? "/api/tags" : "/health"}`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok;
  } catch { return false; }
}
