/**
 * The agent build file format (MEMEX_DECK_PLAN.md C0; v2 from plan A4): type, id rule, validation.
 *
 * `agent-build/2` adds `spec`: the AgentSpec fields Agent Builder edits (guidance contract, skills
 * attached to this agent, tools, memory, expert, role, routing slot). An `agent-build/1` file still
 * reads and is upgraded with an empty `spec`; the next save writes it as v2.
 *
 * Deliberately free of catalog and renderer imports so the main process can validate
 * a build before writing it. Rules: refuse precisely with a path-named error, repair
 * nothing, keep fields this build has never heard of. Pinned by
 * `__tests__/fixtures/deck-build-v1.json`.
 */

export const BUILD_FORMAT = "agent-build/2";
export const LEGACY_BUILD_FORMATS = ["agent-build/1"] as const;

/** The AgentSpec fields a build carries (docs/specs/AGENT_TEAM_SPEC.md section 3). All optional. */
export interface BuildContract { owns?: string; done_means?: string; returns?: string; never?: string[] }
export interface BuildExpert { domain: string; charter: string; knowledge_sources?: Array<{ kind: "kb" | "path" | "url" | "web"; ref: string }> }
export interface BuildSpec {
  role?: string;
  guidance?: { contract?: BuildContract; notes?: string };
  /** Skills attached to this agent only (not installed globally). */
  skills?: string[];
  tools?: { allow?: string[] | null; deny?: string[] };
  memory?: { namespace?: string | null };
  expert?: BuildExpert | null;
  /** Routing slot the agent's model comes from when no model is pinned. */
  routingSlot?: string | null;
}

/**
 * Where an equipped item came from, written when it was acquired. This is what lets the
 * app say "this was here and is gone" instead of treating a vanished item like one that
 * was never fetched. Keyed by catalog item id in `AgentBuild.acquired`.
 */
export type AcquiredRecord =
  | { kind: "skill"; repo: string; sha: string; dir: string; folder: string; at: string }
  | { kind: "model"; engine: string; model: string; at: string };

export interface AgentBuild {
  format: typeof BUILD_FORMAT;
  id: string;
  name: string;
  intent: string;
  /** One of the seven roster seats once deployed (C2); null while a draft. */
  seat: string | null;
  persona: string | null;
  /** Engine binding the build runs on; null until chosen. */
  model: { engine: string; model: string } | null;
  gear: Record<string, string | null | (string | null)[]>;
  catalog: { format: string; forkCommit: string; upstreamDataVersion: number };
  /** What this build has acquired, and from where (see AcquiredRecord). */
  acquired?: Record<string, AcquiredRecord>;
  spec: BuildSpec;
  createdAt?: string;
  updatedAt?: string;
  /** Anything a newer or hand-edited file carries survives a save. */
  [extra: string]: unknown;
}

/** Ids become file names, so they may never contain a path separator or `..`. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const isSafeBuildId = (id: unknown): id is string =>
  typeof id === "string" && id.length <= 80 && SAFE_ID.test(id) && !id.includes("..");

export interface BuildIssue { path: string; message: string }
export type BuildParse = { ok: true; build: AgentBuild } | { ok: false; issues: BuildIssue[] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseBuild(raw: unknown): BuildParse {
  const issues: BuildIssue[] = [];
  const bad = (path: string, message: string) => issues.push({ path, message });
  if (!isRecord(raw)) return { ok: false, issues: [{ path: "$", message: "a build is a JSON object" }] };
  const legacy = (LEGACY_BUILD_FORMATS as readonly unknown[]).includes(raw.format);
  if (raw.format !== BUILD_FORMAT && !legacy) bad("format", `expected "${BUILD_FORMAT}", got ${JSON.stringify(raw.format)}`);
  if (raw.spec !== undefined) {
    const sp = raw.spec as Record<string, unknown>;
    const strList = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === "string");
    if (!isRecord(raw.spec)) bad("spec", "must be an object");
    else {
      if (sp.role !== undefined && typeof sp.role !== "string") bad("spec.role", "must be a string");
      if (sp.skills !== undefined && !strList(sp.skills)) bad("spec.skills", "must be a list of skill names");
      if (sp.guidance !== undefined && !isRecord(sp.guidance)) bad("spec.guidance", "must be an object");
      else if (isRecord(sp.guidance) && isRecord(sp.guidance.contract) && sp.guidance.contract.never !== undefined && !strList(sp.guidance.contract.never)) bad("spec.guidance.contract.never", "must be a list of strings");
      if (sp.tools !== undefined && !isRecord(sp.tools)) bad("spec.tools", "must be an object");
      else if (isRecord(sp.tools) && sp.tools.allow != null && !strList(sp.tools.allow)) bad("spec.tools.allow", "must be a list of tool names or null");
      if (sp.expert != null && (!isRecord(sp.expert) || typeof sp.expert.domain !== "string" || typeof sp.expert.charter !== "string")) bad("spec.expert", "must be null or { domain, charter } strings");
    }
  }
  if (!isSafeBuildId(raw.id)) bad("id", "must be 1-80 characters of letters, digits, '.', '_' or '-', starting with a letter or digit");
  if (typeof raw.name !== "string" || !raw.name.trim()) bad("name", "must be a non-empty string");
  if (raw.intent !== undefined && typeof raw.intent !== "string") bad("intent", "must be a string");
  if (raw.seat !== undefined && raw.seat !== null && typeof raw.seat !== "string") bad("seat", "must be a string or null");
  if (raw.persona !== undefined && raw.persona !== null && typeof raw.persona !== "string") bad("persona", "must be a string or null");
  if (raw.model !== undefined && raw.model !== null) {
    if (!isRecord(raw.model) || typeof raw.model.engine !== "string" || typeof raw.model.model !== "string") {
      bad("model", "must be null or { engine, model } strings");
    }
  }
  if (!isRecord(raw.gear)) bad("gear", "must be an object of slot -> item id");
  else {
    for (const [slot, value] of Object.entries(raw.gear)) {
      if (slot === "belt") {
        if (!Array.isArray(value) || value.some(v => v !== null && typeof v !== "string")) bad("gear.belt", "must be an array of item ids or null");
      } else if (value !== null && typeof value !== "string") bad(`gear.${slot}`, "must be an item id or null");
    }
  }
  if (raw.acquired !== undefined) {
    if (!isRecord(raw.acquired)) bad("acquired", "must be an object of item id -> record");
    else {
      for (const [id, rec] of Object.entries(raw.acquired)) {
        const r = rec as Record<string, unknown>;
        const str = (k: string) => isRecord(rec) && typeof r[k] === "string" && (r[k] as string).length > 0;
        if (!isRecord(rec)) bad(`acquired.${id}`, "must be an object");
        else if (r.kind === "skill") { for (const k of ["repo", "sha", "folder", "at"]) if (!str(k)) bad(`acquired.${id}.${k}`, "must be a non-empty string"); if (typeof r.dir !== "string") bad(`acquired.${id}.dir`, "must be a string"); }
        else if (r.kind === "model") { for (const k of ["engine", "model", "at"]) if (!str(k)) bad(`acquired.${id}.${k}`, "must be a non-empty string"); }
        else bad(`acquired.${id}.kind`, 'must be "skill" or "model"');
      }
    }
  }
  if (!isRecord(raw.catalog) || typeof raw.catalog.format !== "string") bad("catalog", "must record the catalog it was built against");
  if (issues.length) return { ok: false, issues };
  return {
    ok: true,
    build: {
      ...raw,
      format: BUILD_FORMAT,
      id: raw.id as string,
      name: (raw.name as string).trim(),
      intent: typeof raw.intent === "string" ? raw.intent : "",
      seat: (raw.seat as string | null | undefined) ?? null,
      persona: (raw.persona as string | null | undefined) ?? null,
      model: (raw.model as AgentBuild["model"] | undefined) ?? null,
      spec: isRecord(raw.spec) ? (raw.spec as BuildSpec) : {},
    } as AgentBuild,
  };
}


// ── Build -> AgentSpec (docs/specs/AGENT_TEAM_SPEC.md section 7) ───────────────────────────────

export const SPEC_ROLES = ["coordinator", "architect", "coder", "devops", "researcher", "analyst", "verifier"] as const;
const BUILD_KEYS = new Set(["format", "id", "name", "intent", "seat", "persona", "model", "gear", "catalog", "acquired", "spec", "createdAt", "updatedAt"]);

/** Spec ids are `[a-z][a-z0-9_-]*` (max 64); build ids allow capitals and dots. */
export function specIdFor(buildId: string): string {
  let id = buildId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!/^[a-z]/.test(id)) id = `a-${id}`;
  return id.slice(0, 64);
}

/** The user AgentSpec overlay for a build. Nothing is lost: unknown keys go to `builder.extra`. */
export function buildToAgentSpec(build: AgentBuild): Record<string, unknown> {
  const sp = build.spec ?? {};
  const seatRole = (SPEC_ROLES as readonly string[]).includes(build.seat ?? "") ? build.seat! : null;
  const role = sp.role || seatRole || "coder";
  const id = specIdFor(build.id);
  const extra: Record<string, unknown> = Object.fromEntries(Object.entries(build).filter(([k]) => !BUILD_KEYS.has(k)));
  if (id !== build.id) extra.original_id = build.id;
  const kind = sp.expert ? "expert" : role === "verifier" ? "verifier" : role === "coordinator" ? "coordinator" : "worker";
  const spec: Record<string, unknown> = {
    spec: "agent/1", id, version: "1.0.0", name: build.name, kind, role,
    intent: build.intent,
    persona: build.persona ? { pool: [{ name: build.persona }], assign: "first" } : { pool: [], assign: "claim" },
    guidance: { ...(sp.guidance?.contract ? { contract: sp.guidance.contract } : {}), notes: sp.guidance?.notes ?? "" },
    skills: sp.skills ?? [],
    model: {
      ...(sp.routingSlot ? { routing_slot: sp.routingSlot } : {}),
      ...(build.model ? { pinned: { engine: build.model.engine, model: build.model.model } } : {}),
      fallback: "routing",
    },
    tools: { ...(sp.tools?.allow ? { allow: sp.tools.allow } : {}), deny: sp.tools?.deny ?? [] },
    memory: { namespace: sp.memory?.namespace ?? null },
    builder: { gear: build.gear, catalog: build.catalog, acquired: build.acquired ?? {}, seat: build.seat, extra },
    created_at: build.createdAt ?? null,
    updated_at: build.updatedAt ?? null,
  };
  // A worker extends its role's base so the base's notes and tools apply until edited.
  if (kind !== "expert") { spec.extends = `core:${role}`; spec.base_version = "1.0.0"; }
  if (sp.expert) {
    spec.expert = { domain: sp.expert.domain, charter: sp.expert.charter, knowledge_sources: sp.expert.knowledge_sources ?? [] };
    spec.tools = { allow: ["read_file", "list_directory", "glob", "grep", "kb_search"], deny: [] };
  }
  return spec;
}
