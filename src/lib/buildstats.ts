/**
 * Build stat math (MEMEX_LOADOUT_PLAN.md B3) — a faithful port of the
 * upstream scoring model: computeStatsFor(), maxPools(), profileWeights(),
 * bisScore(), bestSet() and beltRecommendations() as found in
 * Agent_Builder/index.html (the fork's v76 stat model).
 *
 * BASE and the stats-key->axis map are upstream CODE, not data — so they
 * live here, not in the catalog asset. The literal fixture totals in
 * buildstats.test.ts pin them: if a fork sync changes upstream's model,
 * these numbers break first and the math must be re-derived (FORK.md).
 *
 * Rules mirrored verbatim:
 * - item.stats fold into core via intellect/autonomy/memory/speed and into
 *   sec.compatibility via reach; item.sec folds 1:1 into secondary.
 * - core.cost = weapon price + Σ belt prices ONLY ("Total = main model +
 *   utility belt"), no BASE.
 * - The COST axis displays INVERTED: eff = pool − raw, clamped at 0 —
 *   cheaper builds score higher.
 * - Pools = BASE + best item per gear plane + top-3 belt contributions,
 *   so a pct is "% of the best build this catalog could produce".
 * - BIS weights: (0.25 + focus[k]) × 1.5 when the profile lists the axis
 *   as core, cost negated, normalized by pool.
 * Divergence (documented): unknown item.sec keys are skipped rather than
 * poisoning the totals with NaN the way the upstream `sec[k]+=v` would.
 */
import type { Catalog, CatalogItem } from "./catalog";
import type { LoadoutState } from "./loadout";
import { itemById } from "./loadout";

export const BASE = { speed: 5, intellect: 5, memory: 5, autonomy: 5, reach: 5 } as const;

/** upstream L2C: item.stats key -> core axis. reach is the special case -> secondary. */
export const STATS_TO_CORE: Record<string, string> = { intellect: "reasoning", autonomy: "agency", memory: "memory", speed: "speed" };
export const REACH_AXIS = "compatibility";

export interface Totals {
  core: Record<string, number>;
  sec: Record<string, number>;
}
export interface Pools {
  core: Record<string, number>;
  sec: Record<string, number>;
  /** upstream MAXCOST: the priciest weapon — the normalizer for per-item cost. */
  maxCost: number;
}

export const coreAxes = (c: Catalog): string[] => Object.keys(c.statAxes.core);
export const secAxes = (c: Catalog): string[] => Object.keys(c.statAxes.secondary);

/** Totals for an equipped loadout — mirrors upstream computeStatsFor(). */
export function computeTotals(catalog: Catalog, state: LoadoutState): Totals {
  const core: Record<string, number> = {};
  const sec: Record<string, number> = {};
  for (const k of coreAxes(catalog)) core[k] = 0;
  for (const k of secAxes(catalog)) sec[k] = 0;

  const add = (it: CatalogItem) => {
    for (const [sk, v] of Object.entries(it.stats ?? {})) {
      const ck = STATS_TO_CORE[sk];
      if (ck && ck in core) core[ck] += v;
      else if (sk === "reach" && REACH_AXIS in sec) sec[REACH_AXIS] += v;
    }
    for (const [sk, v] of Object.entries(it.sec ?? {})) if (sk in sec) sec[sk] += v;
  };

  for (const s of catalog.slots) {
    if (s.id === "belt") continue;
    const it = itemById(catalog, s.id, state.gear[s.id] ?? null);
    if (it) add(it);
  }
  for (const id of state.belt) {
    const it = itemById(catalog, "belt", id);
    if (it) add(it);
  }

  const w = itemById(catalog, "weapon", state.gear.weapon ?? null);
  if ("cost" in core) {
    core.cost = w?.price ?? 0;
    for (const id of state.belt) core.cost += itemById(catalog, "belt", id)?.price ?? 0;
  }

  core.speed += BASE.speed;
  core.reasoning += BASE.intellect;
  core.agency += BASE.autonomy;
  core.memory += BASE.memory;
  if (REACH_AXIS in sec) sec[REACH_AXIS] += BASE.reach;
  return { core, sec };
}

/** Theoretical maximum per axis — mirrors upstream maxPools(). */
export function maxPools(catalog: Catalog): Pools {
  const belts = catalog.items.belt ?? [];
  const core: Record<string, number> = {};
  for (const k of coreAxes(catalog)) {
    if (k === "cost") {
      const wMax = Math.max(0, ...(catalog.items.weapon ?? []).map(i => i.price ?? 0));
      const bSum = belts.map(i => i.price ?? 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      core.cost = Math.max(wMax + bSum, 0.01);
      continue;
    }
    const key = catalog.statAxes.core[k].k ?? k;
    let p = (BASE as Record<string, number>)[key] ?? 0;
    for (const s of catalog.slots) {
      if (s.id === "belt") continue;
      p += Math.max(0, ...(catalog.items[s.id] ?? []).map(i => i.stats?.[key] ?? 0));
    }
    p += belts.map(i => i.stats?.[key] ?? 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    core[k] = Math.max(p, 1);
  }
  const sec: Record<string, number> = {};
  for (const k of secAxes(catalog)) {
    const val = (i: CatalogItem) => Math.max(i.sec?.[k] ?? 0, k === REACH_AXIS ? i.stats?.reach ?? 0 : 0);
    let p = 0;
    for (const s of catalog.slots) {
      if (s.id === "belt") continue;
      p += Math.max(0, ...(catalog.items[s.id] ?? []).map(val));
    }
    p += belts.map(val).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    sec[k] = Math.max(p, 1);
  }
  return { core, sec, maxCost: Math.max(0.01, ...(catalog.items.weapon ?? []).map(i => i.price ?? 0)) };
}

export interface AxisStat {
  axis: string;
  label: string;
  kind: "core" | "sec";
  /** the raw accumulated number (price sum for cost) */
  raw: number;
  /** what the row DISPLAYS: raw for everything but cost, inverted eff for cost */
  value: number;
  /** 0..1 share of the axis pool (cost: of the unspent value) */
  pct: number;
}

export function statRows(catalog: Catalog, pools: Pools, totals: Totals): AxisStat[] {
  const rows: AxisStat[] = [];
  for (const k of coreAxes(catalog)) {
    const raw = totals.core[k] ?? 0;
    const label = catalog.statAxes.core[k].label ?? k;
    if (k === "cost") {
      const eff = Math.max(0, pools.core.cost - raw);
      rows.push({ axis: k, label, kind: "core", raw, value: eff, pct: Math.min(1, eff / pools.core.cost) });
    } else {
      rows.push({ axis: k, label, kind: "core", raw, value: raw, pct: Math.min(1, raw / pools.core[k]) });
    }
  }
  for (const k of secAxes(catalog)) {
    const raw = totals.sec[k] ?? 0;
    rows.push({ axis: k, label: catalog.statAxes.secondary[k].label ?? k, kind: "sec", raw, value: raw, pct: Math.min(1, raw / pools.sec[k]) });
  }
  return rows;
}

/**
 * Radar geometry for the stat theater (B5 polish): one vertex per CORE axis,
 * in statAxes.core order, at angle -90°+i·72° and radius pct·radius. Pure so
 * the dial's math is fixture-testable without a DOM. pct comes from statRows,
 * which already inverts COST (unspent = value) — the radar inherits that rule
 * rather than re-deriving it.
 */
export interface RadarVertex { axis: string; label: string; pct: number; x: number; y: number }
export interface RadarGeometry {
  size: number; cx: number; cy: number; radius: number;
  vertices: RadarVertex[];
  /** the 100% ring, as points (spokes + labels) and an SVG points string (polygon) */
  outer: { axis: string; x: number; y: number }[];
  ring: string;
}

export function radarGeometry(catalog: Catalog, pools: Pools, totals: Totals, radius = 64): RadarGeometry {
  const rows = statRows(catalog, pools, totals).filter(r => r.kind === "core");
  const cx = radius + 34;
  const cy = radius + 26;
  const n = Math.max(rows.length, 1);
  const angleOf = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const vertices: RadarVertex[] = rows.map((r, i) => {
    const a = angleOf(i);
    const p = Math.max(0, Math.min(1, r.pct));
    return { axis: r.axis, label: r.label, pct: p, x: cx + Math.cos(a) * radius * p, y: cy + Math.sin(a) * radius * p };
  });
  const outer = rows.map((r, i) => {
    const a = angleOf(i);
    return { axis: r.axis, x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius };
  });
  const ring = outer.map(o => `${o.x.toFixed(2)},${o.y.toFixed(2)}`).join(" ");
  return { size: radius * 2 + 68, cx, cy, radius, vertices, outer, ring };
}

export type Dir = "up" | "down" | "flat";

/** Which way each axis's DISPLAYED value moved — the pulse behind the ▲/▼ marker. */
export function scoreDirections(catalog: Catalog, pools: Pools, prev: Totals, next: Totals): Record<string, Dir> {
  const out: Record<string, Dir> = {};
  const before = statRows(catalog, pools, prev);
  for (const [i, row] of statRows(catalog, pools, next).entries()) {
    const d = row.value - before[i].value;
    out[row.axis] = d > 0 ? "up" : d < 0 ? "down" : "flat";
  }
  return out;
}

/** Upstream profileWeights(): focus boost + core membership; cost weight is NEGATIVE. */
export function profileWeights(catalog: Catalog, profileId?: string): Record<string, number> {
  const p = catalog.profiles.find(x => x.id === profileId) ?? catalog.profiles[0];
  const coreSet = new Set<string>(Array.isArray(p?.core) ? (p.core as string[]) : coreAxes(catalog));
  const focus = (p?.focus ?? {}) as Record<string, number>;
  const w: Record<string, number> = {};
  for (const k of [...coreAxes(catalog), ...secAxes(catalog)]) {
    const weight = (0.25 + Math.max(0, Number(focus[k]) || 0)) * (coreSet.has(k) ? 1.5 : 1);
    w[k] = k === "cost" ? -weight : weight;
  }
  return w;
}

export function bisScoreItem(catalog: Catalog, pools: Pools, weights: Record<string, number>, it: CatalogItem): number {
  let s = 0;
  for (const [k, w] of Object.entries(weights)) {
    if (k === "cost") {
      s += (w * (it.price ?? 0)) / (pools.maxCost || 1);
    } else if (k in pools.core) {
      const key = catalog.statAxes.core[k].k ?? k;
      s += (w * (it.stats?.[key] ?? 0)) / (pools.core[k] || 1);
    } else {
      const value = (it.sec?.[k] ?? 0) + (k === REACH_AXIS ? it.stats?.reach ?? 0 : 0);
      s += (w * value) / (pools.sec[k] ?? 1);
    }
  }
  return s;
}

/** Best item per gear plane for a profile — mirrors upstream bestSet(). */
export function bestPerSlot(catalog: Catalog, profileId?: string, pools: Pools = maxPools(catalog)): Record<string, string | null> {
  const weights = profileWeights(catalog, profileId);
  const best: Record<string, string | null> = {};
  for (const s of catalog.slots) {
    if (s.id === "belt") continue;
    let topId: string | null = null;
    let topScore = -Infinity;
    for (const it of catalog.items[s.id] ?? []) {
      const sc = bisScoreItem(catalog, pools, weights, it);
      if (sc > topScore) {
        topScore = sc;
        topId = it.id; // stable first-max wins, matching upstream sort()[0]
      }
    }
    best[s.id] = topId;
  }
  return best;
}

/** Upstream beltRecommendations(): top-3 belt-plane items not already worn as gear. */
export function beltRecommendations(catalog: Catalog, state: LoadoutState, profileId?: string, pools: Pools = maxPools(catalog)): CatalogItem[] {
  const weights = profileWeights(catalog, profileId);
  const worn = new Set(Object.values(state.gear).filter(Boolean) as string[]);
  const seen = new Set<string>();
  const scored: { it: CatalogItem; score: number }[] = [];
  for (const it of catalog.items.belt ?? []) {
    if (seen.has(it.id) || worn.has(it.id)) continue;
    seen.add(it.id);
    scored.push({ it, score: bisScoreItem(catalog, pools, weights, it) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3).map(x => x.it);
}
