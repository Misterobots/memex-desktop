/**
 * The deck: named agent builds (MEMEX_DECK_PLAN.md C0/C1) — pure data, no I/O.
 *
 * A build FILE is the artifact (format and validation live in deck-format.ts). This
 * file is the catalog-aware half: moving between the grid and a build file, creating
 * and duplicating. The format is a superset of what a seat deployment (C2) will
 * project into team_config, so F2 can later register the same files whole.
 */
import type { Catalog } from "./catalog";
import { isLocalModelId, parseLocalModelId } from "./local-models";
import { emptyLoadout, type LoadoutState } from "./loadout";
import { BUILD_FORMAT, type AgentBuild } from "./deck-format";

export * from "./deck-format";

const provenance = (catalog: Catalog) => ({
  format: catalog.format, forkCommit: catalog.provenance.forkCommit, upstreamDataVersion: catalog.provenance.upstreamDataVersion,
});

export function newBuildId(now = Date.now(), rand = Math.random()): string {
  return `build-${new Date(now).toISOString().slice(0, 10)}-${Math.floor(rand * 0xffffff).toString(36).padStart(5, "0")}`;
}

/** A blank draft build against this catalog. */
export function createBuild(catalog: Catalog, name: string, now = Date.now(), id = newBuildId(now)): AgentBuild {
  const stamp = new Date(now).toISOString();
  return buildFromLoadout(catalog, {
    format: BUILD_FORMAT, id, name: name.trim() || "Untitled agent", intent: "", seat: null, persona: null, model: null,
    gear: {}, spec: {}, catalog: provenance(catalog), createdAt: stamp, updatedAt: stamp,
  }, emptyLoadout(catalog), now);
}

/** Grid state -> the build file, keeping every other field of `build` as it was. */
export function buildFromLoadout(catalog: Catalog, build: AgentBuild, state: LoadoutState, now = Date.now()): AgentBuild {
  // A served model as the Core Model pins the agent to it; taking it off (or choosing a catalog repo) unpins it.
  const pinned = parseLocalModelId(state.gear.weapon ?? null);
  const model = pinned ?? (isLocalModelId(build.gear.weapon as string | undefined) ? null : build.model);
  return { ...build, model, gear: { ...state.gear, belt: state.belt.slice() }, catalog: provenance(catalog), updatedAt: new Date(now).toISOString() };
}

/**
 * Build file -> grid state. Items the catalog no longer carries are dropped from the
 * grid but reported, so the editor can say so instead of quietly emptying a slot.
 */
export function loadoutFromBuild(catalog: Catalog, build: AgentBuild): { state: LoadoutState; missing: string[] } {
  const state = emptyLoadout(catalog);
  const missing: string[] = [];
  const has = (slot: string, id: string) => (catalog.items[slot] ?? []).some(i => i.id === id);
  for (const slot of Object.keys(state.gear)) {
    const id = build.gear[slot];
    if (typeof id !== "string") continue;
    if (has(slot, id)) state.gear[slot] = id; else missing.push(`${slot}: ${id}`);
  }
  const belt = Array.isArray(build.gear.belt) ? build.gear.belt : [];
  state.belt = state.belt.map((_, i) => {
    const id = belt[i];
    if (typeof id !== "string") return null;
    if (has("belt", id)) return id;
    missing.push(`belt: ${id}`);
    return null;
  });
  return { state, missing };
}

/** A copy that shares nothing with the original: new id, "(copy)" name, fresh stamps. */
export function duplicateBuild(build: AgentBuild, now = Date.now(), id = newBuildId(now)): AgentBuild {
  const stamp = new Date(now).toISOString();
  const copy = JSON.parse(JSON.stringify(build)) as AgentBuild;
  return { ...copy, id, name: `${build.name} (copy)`, seat: null, createdAt: stamp, updatedAt: stamp };
}

export function equippedIn(build: AgentBuild): number {
  let count = 0;
  for (const [slot, value] of Object.entries(build.gear)) {
    if (slot === "belt") count += Array.isArray(value) ? value.filter(Boolean).length : 0;
    else if (value) count += 1;
  }
  return count;
}
