/**
 * Grid → apply plan (MEMEX_LOADOUT_PLAN.md B4) — the adapter from the visual
 * builder's LoadoutState to the FROZEN L-series planner.
 *
 * Nothing here re-implements apply semantics: MODEL→routing rows (engine-bound
 * only, explicit override or unmatched), SKILL→SKILL.md plan, TOOL/PLUGIN/ITEM
 * →checklist, gateway-ids-never-enter-routing — all of that is planApply in
 * buildsheet.ts, unchanged, still covered by buildsheet.test.ts. This file only
 * turns an equipped grid into the sheet-shaped items planApply already speaks.
 *
 * The one decision made here is `categoryOf` — which rule fires for an item.
 * Upstream derives the category from the item's HOME PLANE (`catOf(findItem(id)
 * .slot)` in the fork's exportProfile). A bare id has no home plane (v76 truth:
 * 34 ids live in weapon AND belt, all models; planes sharing an id never
 * disagree on cat), so belt items resolve across the non-belt planes they
 * appear in; anything ambiguous or belt-only degrades honestly to "ITEM".
 */
import type { ApplyPlan, BuildSheet, EngineModel, SheetItem } from "./buildsheet";
import { planApply } from "./buildsheet";
import type { RoutingConfig } from "../../electron/routing-config";
import type { Catalog } from "./catalog";
import { itemUrl } from "./catalog";
import { itemById, type LoadoutState } from "./loadout";

/** slot.cat -> unfurl's item-type label (upstream ITEM_TYPES), utility has no label. */
export const CAT_LABEL: Record<string, string> = { models: "MODEL", plugins: "PLUGIN", skills: "SKILL", tools: "TOOL" };

/** Category by home plane; ambiguous or belt-only ids become ITEM (see file header). */
export function categoryOf(catalog: Catalog, slotId: string, itemId: string): string {
  const catOf = (id: string) => catalog.slots.find(s => s.id === id)?.cat ?? "";
  if (slotId !== "belt") return CAT_LABEL[catOf(slotId)] ?? "ITEM";
  const homes = new Set<string>();
  for (const [plane, list] of Object.entries(catalog.items)) {
    if (plane === "belt") continue;
    if (list.some(i => i.id === itemId)) homes.add(catOf(plane));
  }
  if (homes.size !== 1) return "ITEM"; // 0 homes (belt-only) or disagreeing planes — never a guess
  return CAT_LABEL[[...homes][0]] ?? "ITEM";
}

/** Equipped grid -> the sheet shape planApply consumes (upstream export order:
 *  gear planes by slot, then belt frames; empties skipped). */
export function sheetFromLoadout(catalog: Catalog, state: LoadoutState): BuildSheet {
  const items: SheetItem[] = [];
  for (const s of catalog.slots) {
    if (s.id === "belt") continue;
    const it = itemById(catalog, s.id, state.gear[s.id] ?? null);
    if (it) items.push({ slot: s.id, slotName: s.name, category: categoryOf(catalog, s.id, it.id), repo: it.id, name: it.name, url: itemUrl(it), why: it.desc });
  }
  for (const id of state.belt) {
    const it = itemById(catalog, "belt", id);
    if (it) items.push({ slot: "belt", slotName: "Utility Belt", category: categoryOf(catalog, "belt", it.id), repo: it.id, name: it.name, url: itemUrl(it), why: it.desc });
  }
  const p = catalog.profiles[0];
  return {
    format: "agent-build-sheet/1",
    profile: { id: typeof p?.id === "string" ? p.id : undefined, name: p?.name ?? "Loadout" },
    items,
  };
}

/** The plan for what applying this loadout would change. `current` is the live
 *  routing table, `engineModels` everything configured engines actually serve,
 *  `overrides` the user's explicit slot->engine+model picks for unmatched MODELs. */
export function planLoadout(
  catalog: Catalog,
  state: LoadoutState,
  current: RoutingConfig,
  engineModels: EngineModel[],
  overrides: Record<string, EngineModel> = {},
): ApplyPlan {
  return planApply(sheetFromLoadout(catalog, state), current, engineModels, overrides);
}
