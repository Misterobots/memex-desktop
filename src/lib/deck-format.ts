/**
 * The `agent-build/1` file format (MEMEX_DECK_PLAN.md C0): type, id rule, validation.
 *
 * Deliberately free of catalog and renderer imports so the main process can validate
 * a build before writing it. Rules: refuse precisely with a path-named error, repair
 * nothing, keep fields this build has never heard of. Pinned by
 * `__tests__/fixtures/deck-build-v1.json`.
 */

export const BUILD_FORMAT = "agent-build/1";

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
  if (raw.format !== BUILD_FORMAT) bad("format", `expected "${BUILD_FORMAT}", got ${JSON.stringify(raw.format)}`);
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
    } as AgentBuild,
  };
}

