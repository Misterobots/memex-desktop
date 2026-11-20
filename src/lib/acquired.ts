/**
 * What of the catalog this machine actually has (MEMEX_DECK_PLAN.md, acquisition).
 *
 * The catalog is 267 repositories; almost none belong on any one computer. This says,
 * per item, whether it is already here — so the builder can show the difference and
 * only ever fetch what an agent has been given. It reports what can be CHECKED:
 *
 *  - MODEL  → ready when a configured engine serves it (same exact-match rule the
 *             Apply planner uses; a repo id is never mapped to a tag by guesswork).
 *  - SKILL  → ready when its SKILL.md exists under ~/.agents/skills/<slug>/.
 *  - TOOL / PLUGIN / ITEM → "manual": catalog entries are not automatically bound to
 *             runtime integrations. Connected MCP servers are managed separately under
 *             Skills & Plugins and must not be inferred from a catalog item's presence.
 *
 * A fifth state exists because "never fetched" and "was here, now gone" need different
 * answers. The first is a choice not yet made; the second is a thing that broke, and
 * the build's acquisition ledger (AgentBuild.acquired) is what tells them apart:
 *
 *  - missing → recorded as acquired, no longer found where it was put.
 *
 * `null` for a source means "could not be read" (no bridge, scan failed), which is
 * reported as "unknown" — never as "not acquired".
 */
import { matchEngineModel, skillSlug, type EngineModel } from "./buildsheet";
import type { Catalog } from "./catalog";
import type { AcquiredRecord } from "./deck-format";
import { categoryOf } from "./loadoutapply";
import { parseLocalModelId } from "./local-models";

export type Availability = "ready" | "not-acquired" | "missing" | "manual" | "unknown";
export type Ledger = Record<string, AcquiredRecord> | undefined;

export interface AcquiredEnv {
  /** Every model any configured engine serves, or null when that could not be read. */
  engineModels: EngineModel[] | null;
  /** Slugs of installed skills, or null when the skills folder could not be read. */
  skillSlugs: Set<string> | null;
}

export const UNKNOWN_ENV: AcquiredEnv = { engineModels: null, skillSlugs: null };

/** Skill folders this item may live in: its own slug, a collection's `slug--name`, or what the ledger recorded. */
function skillFolderPresent(itemId: string, slugs: Set<string>, ledger: Ledger): boolean {
  const slug = skillSlug(itemId);
  if (slugs.has(slug)) return true;
  for (const folder of slugs) if (folder.startsWith(`${slug}--`)) return true;
  const rec = ledger?.[itemId];
  return rec?.kind === "skill" && slugs.has(rec.folder);
}

export function availabilityOf(catalog: Catalog, slotId: string, itemId: string, env: AcquiredEnv, ledger?: Ledger): Availability {
  const category = categoryOf(catalog, slotId, itemId);
  if (category === "MODEL") {
    if (!env.engineModels) return "unknown";
    const local = parseLocalModelId(itemId);
    if (local) return env.engineModels.some(m => m.engine === local.engine && m.model === local.model) ? "ready" : "missing";
    if (matchEngineModel(itemId, env.engineModels)) return "ready";
    const rec = ledger?.[itemId];
    if (rec?.kind === "model") {
      // Acquired earlier under whatever tag the user mapped or pulled: still served?
      return env.engineModels.some(m => m.engine === rec.engine && m.model === rec.model) ? "ready" : "missing";
    }
    return "not-acquired";
  }
  if (category === "SKILL") {
    if (!env.skillSlugs) return "unknown";
    if (skillFolderPresent(itemId, env.skillSlugs, ledger)) return "ready";
    return ledger?.[itemId]?.kind === "skill" ? "missing" : "not-acquired";
  }
  return "manual";
}

export interface AcquiredSummary { ready: number; toAcquire: number; missing: number; manual: number; unknown: number }

/** Counts for what a loadout has equipped — the "what would this cost me" line. */
export function summarize(
  catalog: Catalog,
  equipped: Array<{ slotId: string; itemId: string }>,
  env: AcquiredEnv,
  ledger?: Ledger,
): AcquiredSummary {
  const out: AcquiredSummary = { ready: 0, toAcquire: 0, missing: 0, manual: 0, unknown: 0 };
  for (const { slotId, itemId } of equipped) {
    const a = availabilityOf(catalog, slotId, itemId, env, ledger);
    if (a === "ready") out.ready++;
    else if (a === "not-acquired") out.toAcquire++;
    else if (a === "missing") out.missing++;
    else if (a === "manual") out.manual++;
    else out.unknown++;
  }
  return out;
}

export const AVAILABILITY_LABEL: Record<Availability, string> = {
  ready: "ready",
  "not-acquired": "not acquired",
  missing: "missing",
  manual: "manual",
  unknown: "",
};
