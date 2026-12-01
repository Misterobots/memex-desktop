/**
 * Agent and team specs through the runtime (plan A4). The runtime validates with the same schema it
 * loads with, so a refused save comes back as plain issues naming the field, and nothing is written.
 */
import { apiFetch } from "./api-fetch";
import { buildToAgentSpec, type AgentBuild } from "./deck-format";
import { getAgentRuntime } from "./runtime-urls";

export type SpecKind = "agents" | "teams";

export interface SpecSummary {
  ref: string;
  id: string;
  name: string;
  namespace: string;
  editable: boolean;
  extends?: string | null;
  kind?: string;
  role?: string;
  members?: number;
  loop?: string;
  flagged?: string[];
  issues: string[];
}

export interface SpecListing { agents: SpecSummary[]; teams: SpecSummary[]; load_errors: string[] }

export interface TeamMemberView { id: string; agent_ref: string; name: string; kind: string; role: string; count: number | "auto" }
export interface TeamView {
  ref: string;
  name: string;
  deliverable: string;
  loop: string;
  max_parallel: number;
  culture: string;
  judge: string;
  flagged: string[];
  members: TeamMemberView[];
  edges: Array<{ from: string; to: string; kind: string }>;
}

export type SpecResult<T> = { ok: true; value: T } | { ok: false; issues: string[] };

const base = () => `${getAgentRuntime()}/api/v1/specs`;

/** The runtime's refusal as a list of plain sentences. */
async function issuesOf(r: Response): Promise<string[]> {
  const data = await r.json().catch(() => ({}));
  const detail = data?.detail;
  if (Array.isArray(detail?.issues)) return detail.issues.map(String);
  if (typeof detail === "string") return [detail];
  if (Array.isArray(detail)) return detail.map((d: { loc?: unknown[]; msg?: string }) => `${(d.loc ?? []).slice(1).join(".")}: ${d.msg ?? "invalid"}`);
  return [r.status === 503 ? "The runtime can't load specs right now." : `The runtime refused this (HTTP ${r.status}).`];
}

async function call<T>(path: string, init: RequestInit = {}): Promise<SpecResult<T>> {
  try {
    const r = await apiFetch(`${base()}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return { ok: false, issues: await issuesOf(r) };
    return { ok: true, value: (await r.json()) as T };
  } catch (error) {
    return { ok: false, issues: [`Couldn't reach the runtime: ${error instanceof Error ? error.message : String(error)}`] };
  }
}

const enc = encodeURIComponent;

export const listSpecs = () => call<SpecListing>("");
export const getTeam = (ref: string) => call<{ ref: string; raw: Record<string, unknown>; editable: boolean; team: TeamView | null; issues: string[] }>(`/teams/${enc(ref)}`);
export const getAgent = (ref: string) => call<{ ref: string; raw: Record<string, unknown>; editable: boolean; resolved: Record<string, unknown> | null; issues: string[] }>(`/agents/${enc(ref)}`);
export const validateSpec = (kind: SpecKind, data: Record<string, unknown>) =>
  call<{ issues: string[] }>("/validate", { method: "POST", body: JSON.stringify({ kind, data }) });
export const saveSpec = (kind: SpecKind, data: Record<string, unknown>) =>
  call<{ ref: string }>(`/${kind}/${enc(String(data.id))}`, { method: "PUT", body: JSON.stringify({ data }) });
export const deleteSpec = (kind: SpecKind, id: string) =>
  call<{ deleted: Record<string, unknown> }>(`/${kind}/${enc(id)}`, { method: "DELETE" });
export const deploySpec = (teamRef: string, memberId: string, agentRef: string) =>
  call<{ ref: string }>("/deploy", { method: "POST", body: JSON.stringify({ team_ref: teamRef, member_id: memberId, agent_ref: agentRef }) });

// -- bundles (plan A5) -------------------------------------------------------------------------------------------

export interface BundlePlan {
  team: string;
  team_id: string;
  agents: string[];
  issues: string[];
  replaces: string[];
  requires_modules: string[];
  skills: Array<{ name: string; sha256: string }>;
  skills_root: string;
}

export const exportBundle = (teamRef: string) => call<{ filename: string; data_b64: string }>(`/teams/${enc(teamRef)}/bundle`);
export const previewBundle = (dataB64: string) => call<BundlePlan>("/bundles/preview", { method: "POST", body: JSON.stringify({ data_b64: dataB64 }) });
export const installBundle = (dataB64: string, approvedSkills: string[]) =>
  call<{ team: string; agents: string[]; skills: string[] }>("/bundles/install", { method: "POST", body: JSON.stringify({ data_b64: dataB64, approved_skills: approvedSkills }) });

/** Save a build's AgentSpec overlay. Returns the runtime's issues when it would not load. */
export const syncBuildSpec = (build: AgentBuild) => saveSpec("agents", buildToAgentSpec(build));

/**
 * One-time migration (AGENT_TEAM_SPEC.md section 7): every deck build without a user overlay gets one.
 * Idempotent; returns the builds whose overlay the runtime refused, with why.
 */
export async function migrateBuilds(builds: AgentBuild[], listing: SpecListing): Promise<Array<{ build: AgentBuild; issues: string[] }>> {
  const have = new Set(listing.agents.filter(a => a.namespace === "user").map(a => a.id));
  const refused: Array<{ build: AgentBuild; issues: string[] }> = [];
  for (const build of builds) {
    const spec = buildToAgentSpec(build);
    if (have.has(String(spec.id))) continue;
    const r = await saveSpec("agents", spec);
    if (!r.ok) refused.push({ build, issues: r.issues });
  }
  return refused;
}
