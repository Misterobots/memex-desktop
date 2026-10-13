/**
 * Catalog asset loader for the Loadout builder (MEMEX_LOADOUT_PLAN.md B0).
 *
 * The catalog is the curated 267-repo item plane extracted from the tracked
 * unfurl fork (`Agent_Builder/fork/export_catalog.mjs`). Pure parsing + shape
 * validation with path-named errors — same dialect as buildsheet.ts, same rule
 * the repo lives by: refuse precisely, repair nothing.
 */
import raw from "./catalog/unfurl-catalog.json";

export const CATALOG_FORMAT = "unfurl-catalog/1";

export interface CatalogItem {
  id: string;
  name: string;
  maker?: string;
  rarity: string;
  logo?: string;
  icon?: string;
  price?: number;
  stats: Record<string, number>;
  sec?: Record<string, number>;
  desc?: string;
  use_when: string[];
  url?: string;
}

export interface CatalogSlot {
  id: string;
  name: string;
  role?: string;
  icon?: string;
  blurb?: string;
  tip?: string;
  cat: string;
}

export interface CatalogProfile {
  id: string;
  name?: string;
  purpose?: string;
  tagline?: string;
  [key: string]: unknown;
}

export interface Catalog {
  format: string;
  provenance: { forkCommit: string; upstreamDataVersion: number; extracted: string; note?: string };
  meta: { title?: string; dataVersion?: number };
  rarityLabels: Record<string, string>;
  statAxes: {
    /** k = the item.stats key that feeds this axis (upstream alias, e.g. reasoning->intellect); money = dollar-style axis */
    core: Record<string, { label?: string; desc?: string; k?: string; money?: boolean }>;
    secondary: Record<string, { label?: string; desc?: string }>;
  };
  slots: CatalogSlot[];
  items: Record<string, CatalogItem[]>;
  profiles: CatalogProfile[];
}

export type CatalogParse = { ok: true; catalog: Catalog } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** validateCatalog(rawUnknown) — shape checks that name the failing path. */
export function parseCatalog(source: unknown): CatalogParse {
  if (!isObj(source)) return { ok: false, error: "catalog is not an object" };
  if (source.format !== CATALOG_FORMAT) return { ok: false, error: `format is ${JSON.stringify(source.format)}, expected "${CATALOG_FORMAT}"` };
  if (!isObj(source.items)) return { ok: false, error: "items map missing" };
  if (!Array.isArray(source.slots) || !source.slots.length) return { ok: false, error: "slots[] missing or empty" };
  const items = source.items as Record<string, unknown>;
  for (const [slotId, list] of Object.entries(items)) {
    if (!Array.isArray(list)) return { ok: false, error: `items.${slotId} is not an array` };
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (!isObj(it)) return { ok: false, error: `items.${slotId}[${i}] is not an object` };
      for (const key of ["id", "name", "rarity"] as const) {
        if (typeof it[key] !== "string") return { ok: false, error: `items.${slotId}[${i}].${key} is missing` };
      }
      if (!isObj(it.stats)) return { ok: false, error: `items.${slotId}[${i}].stats is missing` };
      if (!Array.isArray(it.use_when)) return { ok: false, error: `items.${slotId}[${i}].use_when is not an array` };
    }
  }
  for (let i = 0; i < (source.slots as unknown[]).length; i++) {
    const s = (source.slots as unknown[])[i];
    if (!isObj(s) || typeof s.id !== "string" || typeof s.cat !== "string") {
      return { ok: false, error: `slots[${i}] needs id and cat` };
    }
  }
  const prov = source.provenance;
  if (!isObj(prov) || typeof prov.forkCommit !== "string") return { ok: false, error: "provenance.forkCommit missing" };
  return { ok: true, catalog: source as unknown as Catalog };
}

let cached: Catalog | null = null;
let cachedError: string | null = null;

/** The shipped asset, parsed once. Throws are NOT the API — read the null case. */
export function loadCatalog(): { catalog: Catalog | null; error: string | null } {
  if (cached) return { catalog: cached, error: null };
  if (cachedError) return { catalog: null, error: cachedError };
  const r = parseCatalog(raw);
  if (r.ok) { cached = r.catalog; return { catalog: cached, error: null }; }
  cachedError = r.error;
  return { catalog: null, error: cachedError };
}

export function catalogStats(c: Catalog): { items: number; bySlot: Record<string, number>; byRarity: Record<string, number> } {
  const bySlot: Record<string, number> = {};
  const byRarity: Record<string, number> = {};
  let items = 0;
  for (const [slotId, list] of Object.entries(c.items)) {
    bySlot[slotId] = list.length;
    items += list.length;
    for (const it of list) byRarity[it.rarity] = (byRarity[it.rarity] ?? 0) + 1;
  }
  return { items, bySlot, byRarity };
}

/** The repo url for an item — ids ARE org/repo (the fork's proven rule), url field wins when present. */
export function itemUrl(it: CatalogItem): string {
  return it.url || `https://github.com/${it.id}`;
}
