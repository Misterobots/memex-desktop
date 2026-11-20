/**
 * What the app knows about its engines AFTER setup: which ones exist, which answer,
 * and what a run should do about a role routed at one that does not.
 *
 * Pure (no Node APIs) because the renderer imports it too: Settings flags dangling
 * routes with `routeProblems`, the status pill words its Ollama line with
 * `summariseOllama`. The probing that produces the statuses lives in
 * engine-monitor.ts (main process only).
 *
 * The Ollama host policy is not restated here — `engineAllowed` defers to
 * ollama-host-policy.ts, and nothing in this file ever picks an engine whose
 * `allowed` is false. A disallowed address is not a fallback candidate, ever.
 */
import { isLocalOllamaUrl } from "./ollama-host-policy";
import {
  API_ENGINE_ID, DEFAULT_SLOT, ROUTING_ROWS, buildRoleRoute, runRoleMap, runRoleRoutes,
  type EngineConfig, type RoleEngineRoute, type RoutingConfig,
} from "./routing-config";

export type EngineSource =
  /** Saved in the routing table by the user (or by setup). */
  | "configured"
  /** A Memex-managed GPU lane. */
  | "lane"
  /** Found by discovery and merged into the table. */
  | "discovered"
  /** The active profile's single `ollama` URL, when no engine already covers it. Never saved. */
  | "profile";

export interface EngineStatus {
  id: string;
  label: string;
  kind: EngineConfig["kind"];
  baseUrl: string;
  source: EngineSource;
  /** Host policy verdict: a remote Ollama is allowed only with `allowRemote: true`. */
  allowed: boolean;
  /** Answered its probe last time. Always false for an engine that is not allowed (it is never probed). */
  reachable: boolean;
  /** ISO time of the last successful probe, kept across later failures. */
  lastSeen?: string;
  /** ISO time of the last probe attempt. */
  checkedAt: string;
  managedGpuLane?: boolean;
}

export interface EngineSnapshot {
  engines: EngineStatus[];
  checkedAt: string;
}

/** Whether Memex may talk to this engine at all (the Ollama host policy; llama.cpp has none). */
export function engineAllowed(engine: Pick<EngineConfig, "kind" | "baseUrl" | "allowRemote">, local: string[]): boolean {
  if (engine.kind !== "ollama") return true;
  return engine.allowRemote === true || isLocalOllamaUrl(engine.baseUrl, local);
}

export function engineLabel(id: string, engine: { label?: string } | undefined): string {
  const label = (engine?.label ?? "").trim();
  return label || id;
}

// ---------------------------------------------------------------------------
// Health: "Local models" is reachable if ANY allowed Ollama engine answers
// ---------------------------------------------------------------------------

export interface OllamaSummary {
  state: "connected" | "disconnected";
  /** Label of the engine that answered (first reachable; configured ones outrank the implicit profile URL). */
  via: string | null;
  engines: Array<Pick<EngineStatus, "id" | "label" | "source" | "reachable" | "baseUrl" | "managedGpuLane">>;
  /** What to do, when nothing answers. Empty when connected. */
  fix: string;
  /** True only when no Ollama engine is configured or answers — the only time "start Ollama" is right. */
  suggestStartOllama: boolean;
}

export function summariseOllama(engines: readonly EngineStatus[] | undefined): OllamaSummary {
  const ollama = (engines ?? []).filter((e) => e.kind === "ollama" && e.allowed);
  const rank = (e: EngineStatus) => (e.source === "profile" ? 1 : 0);
  const ordered = [...ollama].sort((a, b) => rank(a) - rank(b));
  const list = ordered.map(({ id, label, source, reachable, baseUrl, managedGpuLane }) => ({ id, label, source, reachable, baseUrl, managedGpuLane }));
  const up = ordered.find((e) => e.reachable);
  if (up) return { state: "connected", via: up.label, engines: list, fix: "", suggestStartOllama: false };

  const configured = ordered.filter((e) => e.source !== "profile");
  if (configured.length === 0) {
    return { state: "disconnected", via: null, engines: list, fix: "Start Ollama, then choose Check connection.", suggestStartOllama: true };
  }
  const lanes = configured.filter((e) => e.managedGpuLane || e.source === "lane");
  const down = configured[0]!;
  const fix = lanes.length
    ? `${lanes.length === 1 ? `${lanes[0]!.label} isn't responding` : "Your GPU lanes aren't responding"}. Open Settings → GPU lanes to start ${lanes.length === 1 ? "it" : "them"}, then choose Check connection.`
    : `${down.label} isn't responding at ${down.baseUrl}. Start it or correct its address in Settings, then choose Check connection.`;
  return { state: "disconnected", via: null, engines: list, fix, suggestStartOllama: false };
}

// ---------------------------------------------------------------------------
// Routes: dangling / unreachable / blocked
// ---------------------------------------------------------------------------

export type EngineAvailability = "ok" | "missing" | "unreachable" | "blocked";

/** Does `engineId` exist in the table, may it be used, and did it last answer?
 * An engine with no status yet counts as available (unknown is not down) unless the
 * host policy already forbids its address. */
export function engineAvailability(
  routing: RoutingConfig, statuses: readonly EngineStatus[] | null | undefined, engineId: string, local?: string[],
): EngineAvailability {
  const engine = routing.engines?.[engineId];
  if (!engine) return "missing";
  const status = statuses?.find((s) => s.id === engineId);
  // With neither a status nor this machine's addresses the policy cannot be judged here
  // (the renderer has no address list); main always supplies them, and a status carries the verdict.
  const allowed = status ? status.allowed : local ? engineAllowed(engine, local) : true;
  if (!allowed) return "blocked";
  if (status && !status.reachable) return "unreachable";
  return "ok";
}

export interface RouteProblem {
  slot: string;
  engineId: string;
  problem: Exclude<EngineAvailability, "ok">;
  message: string;
}

function problemMessage(slot: string, engineId: string, problem: Exclude<EngineAvailability, "ok">): string {
  if (problem === "missing") return `${slot}: engine '${engineId}' doesn't exist in your engines. Pick another engine for this row.`;
  if (problem === "blocked") return `${slot}: engine '${engineId}' is on another machine and isn't allowed. Allow it in config.json (allowRemote) or pick a local engine.`;
  return `${slot}: engine '${engineId}' isn't answering right now. Start it, or pick another engine for this row.`;
}

/** Every slot whose engine is missing, blocked or not answering. Never rewrites anything. */
export function routeProblems(
  routing: RoutingConfig | null | undefined, statuses: readonly EngineStatus[] | null | undefined, local?: string[],
): RouteProblem[] {
  if (!routing) return [];
  const out: RouteProblem[] = [];
  for (const [slot, target] of Object.entries(routing.routing ?? {})) {
    if (!target || target.engine === API_ENGINE_ID) continue;
    const availability = engineAvailability(routing, statuses, target.engine, local);
    if (availability !== "ok") out.push({ slot, engineId: target.engine, problem: availability, message: problemMessage(slot, target.engine, availability) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Run-time fallback
// ---------------------------------------------------------------------------

export interface RolePlan {
  roleModels: Record<string, string>;
  roleRoutes: Record<string, RoleEngineRoute>;
  /** Visible sentences, one per role that could not use its routed engine. */
  notices: string[];
}

/**
 * The per-role plan for one run, with missing/unreachable engines replaced by
 * `routing.default` WHEN that default is itself usable (present, allowed, answering —
 * or an API provider). When it is not, the role is left out so the runtime uses its
 * own defaults; there is never a hop to some third engine, and never to a disallowed
 * host. The saved table is not touched.
 */
export function planRoleRouting(
  routing: RoutingConfig | null | undefined, statuses: readonly EngineStatus[] | null | undefined, local: string[] = [],
): RolePlan {
  const roleModels = { ...runRoleMap(routing) };
  const roleRoutes = { ...runRoleRoutes(routing) };
  const notices: string[] = [];
  if (!routing || routing.runStyle === "single") return { roleModels, roleRoutes, notices };

  const fallback = routing.routing?.[DEFAULT_SLOT];
  const fallbackUsable = !!fallback && fallback.model.trim() !== ""
    && (fallback.engine === API_ENGINE_ID || engineAvailability(routing, statuses, fallback.engine, local) === "ok");

  for (const row of ROUTING_ROWS) {
    if (!row.role || !row.perRoleBindable) continue;
    const target = routing.routing?.[row.key];
    if (!target || target.engine === API_ENGINE_ID) continue;
    if (engineAvailability(routing, statuses, target.engine, local) === "ok") continue;

    const role = row.role;
    const name = row.label;
    delete roleRoutes[role];
    delete roleModels[role];
    if (fallback && fallbackUsable) {
      if (fallback.engine === API_ENGINE_ID) roleModels[role] = fallback.model.trim();
      else {
        roleRoutes[role] = buildRoleRoute(routing, fallback.engine, fallback.model);
        roleModels[role] = fallback.model.trim();
      }
      notices.push(`${name}: engine '${target.engine}' isn't available — using your default ${fallback.model.trim()}.`);
    } else {
      notices.push(`${name}: engine '${target.engine}' isn't available and your default isn't either — using the runtime's own model for this role.`);
    }
  }
  return { roleModels, roleRoutes, notices };
}

/**
 * Routes that send every per-role-bindable role to the engine serving the model the user picked.
 *
 * The runtime only reaches an Ollama other than its own `OLLAMA_HOST` through a validated role route, and a
 * discovered engine (a Docker Ollama, a lane on a random loopback port) is not in `OLLAMA_HOST`. Without these
 * routes a Collective run asks for a model the runtime cannot find, and is refused. `nativeRuntime` is true when
 * the runtime is Memex's own child process, which reaches this machine's loopback addresses as-is; a container
 * runtime needs a saved `runtimeBaseUrl`, so none is invented for it.
 */
export function selectedModelRoutes(
  routing: RoutingConfig | null | undefined,
  engine: { id: string; kind: string; baseUrl: string },
  model: string,
  nativeRuntime: boolean,
): Record<string, RoleEngineRoute> {
  const name = model.trim();
  if (!name || engine.kind !== "ollama") return {};
  const saved = routing?.engines?.[engine.id];
  const base: RoleEngineRoute = saved && routing
    ? buildRoleRoute(routing, engine.id, name)
    : { engine_id: engine.id, engine_kind: "ollama", base_url: engine.baseUrl.trim().replace(/\/+$/, ""), model: name };
  if (base.runtime_base_url === undefined && nativeRuntime) base.runtime_base_url = base.base_url;
  const routes: Record<string, RoleEngineRoute> = {};
  for (const row of ROUTING_ROWS) if (row.role && row.perRoleBindable) routes[row.role] = { ...base };
  return routes;
}

/**
 * The Ollama engines the runtime should know about, at the address the runtime reaches each by (a saved
 * `runtimeBaseUrl` wins, for a runtime in a container): every allowed, answering engine, with managed GPU lanes
 * kept apart because the runtime only places work on a lane when no other engine serves the model.
 */
export function runtimeEngineHosts(statuses: readonly EngineStatus[], routing: RoutingConfig | null | undefined): { hosts: string[]; laneHosts: string[] } {
  const hosts: string[] = [];
  const laneHosts: string[] = [];
  for (const s of statuses) {
    if (s.kind !== "ollama" || !s.allowed || !s.reachable) continue;
    const saved = routing?.engines?.[s.id] as (EngineConfig & { runtimeBaseUrl?: unknown }) | undefined;
    const url = (typeof saved?.runtimeBaseUrl === "string" && saved.runtimeBaseUrl.trim() ? saved.runtimeBaseUrl : s.baseUrl).trim().replace(/\/+$/, "");
    const into = s.managedGpuLane || s.source === "lane" ? laneHosts : hosts;
    if (url && !into.includes(url)) into.push(url);
  }
  return { hosts, laneHosts };
}
