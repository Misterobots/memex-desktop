// @vitest-environment jsdom
/**
 * B3 tests: the ported upstream scoring model. The real-asset literals pin
 * BASE/L2C/reach/cost rules against the shipped catalog (fork v76); the
 * synthetic catalog has hand-computed pools/scores/weights so every formula
 * is asserted with exact numbers, and the thrifty-profile test only passes
 * if the COST term is really NEGATED (cheaper scores higher).
 */
import { describe, expect, it } from "vitest";
import { loadCatalog, type Catalog } from "../catalog";
import { emptyLoadout, equip } from "../loadout";
import {
  BASE, beltRecommendations, bestPerSlot, bisScoreItem, computeTotals,
  maxPools, profileWeights, radarGeometry, scoreDirections, statRows,
} from "../buildstats";

const { catalog } = loadCatalog();
if (!catalog) throw new Error("catalog asset must parse for these tests");

/* ---------- real asset: hand-computed fixture totals ---------- */

describe("computeTotals on the real catalog", () => {
  it("empty build = BASE on every fed axis, 0 elsewhere", () => {
    expect(BASE).toEqual({ speed: 5, intellect: 5, memory: 5, autonomy: 5, reach: 5 }); // upstream const BASE
    const t = computeTotals(catalog, emptyLoadout(catalog));
    expect(t.core).toEqual({ reasoning: 5, agency: 5, memory: 5, speed: 5, cost: 0 });
    expect(t.sec).toEqual({ longterm: 0, research: 0, writing: 0, specialty: 0, compatibility: 5 });
  });

  it("weapon-only DeepSeek-V3: intellect->reasoning, reach->compatibility, cost=price", () => {
    // asset truth: stats {intellect 46, autonomy 5, memory 5, speed 20, reach 20}, sec all 2, price 52
    const t = computeTotals(catalog, equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3"));
    expect(t.core).toEqual({ reasoning: 51, agency: 10, memory: 10, speed: 25, cost: 52 });
    expect(t.sec).toEqual({ longterm: 2, research: 2, writing: 2, specialty: 2, compatibility: 27 }); // 5 base + 20 reach + 2 sec
  });

  it("a belt-held copy adds exactly its own mapped contributions on top (additivity)", () => {
    const beltCopy = catalog.items.belt[0]; // deepseek-ai/DeepSeek-V3 also lives in belt
    const only = computeTotals(catalog, emptyLoadout(catalog));
    const w = equip(emptyLoadout(catalog), "weapon", catalog.items.weapon[0].id);
    const base = computeTotals(catalog, w);
    const both = computeTotals(catalog, { ...w, belt: [beltCopy.id, null, null] });
    const core = { ...base.core };
    const sec = { ...base.sec };
    for (const [sk, v] of Object.entries(beltCopy.stats ?? {})) {
      if (sk === "intellect") core.reasoning += v;
      else if (sk === "autonomy") core.agency += v;
      else if (sk === "memory") core.memory += v;
      else if (sk === "speed") core.speed += v;
      else if (sk === "reach") sec.compatibility += v; // upstream feeds reach into the SEC axis
    }
    for (const [sk, v] of Object.entries(beltCopy.sec ?? {})) sec[sk] += v;
    // compatibility is fed TWICE by this copy (reach + its own sec.compatibility) — upstream-faithful
    core.cost += beltCopy.price ?? 0; // cost: weapon + belt ONLY — the belt copy's price lands on it
    expect(both.core).toEqual(core);
    expect(both.sec).toEqual(sec);
    // and a non-weapon, non-belt item never touches cost
    expect(only.core.cost).toBe(0);
  });
});

/* ---------- synthetic catalog: exact hand-computed formulas ---------- */

// weapon: strong(intellect 40, price 90) / cheap(intellect 20, price 10, other stats half)
// helm: one item (+5 each axis, sec 3); belt: a/cheap DUP (id shared with weapon!), util1, util2
// pools: cost 90+10+7+5=112 | reasoning 5+45+23=73 | agency/memory/speed 5+9+5=19
// sec longterm..specialty 4+1=5 | compatibility 9+5=14 | maxCost 90
const synth = {
  format: "unfurl-catalog/1",
  provenance: { forkCommit: "0".repeat(40), upstreamDataVersion: 1, extracted: "test" },
  meta: {},
  rarityLabels: {},
  statAxes: {
    core: {
      reasoning: { k: "intellect", label: "REASONING" },
      agency: { k: "autonomy", label: "AGENCY" },
      memory: { k: "memory", label: "MEMORY" },
      speed: { k: "speed", label: "SPEED" },
      cost: { money: true, label: "COST (VALUE)" },
    },
    secondary: {
      longterm: { label: "LONG-TERM" }, research: { label: "RESEARCH" }, writing: { label: "WRITING" },
      specialty: { label: "SPECIALTY" }, compatibility: { label: "COMPATIBILITY" },
    },
  },
  slots: [
    { id: "weapon", name: "Weapon", cat: "models" },
    { id: "helm", name: "Helm", cat: "plugins" },
    { id: "belt", name: "Belt", cat: "utility" },
  ],
  items: {
    weapon: [
      { id: "a/strong", name: "Strong", rarity: "rare", price: 90, stats: { intellect: 40, autonomy: 4, memory: 4, speed: 4, reach: 4 }, sec: { longterm: 1, research: 1, writing: 1, specialty: 1, compatibility: 1 }, use_when: [] },
      { id: "a/cheap", name: "Cheap", rarity: "common", price: 10, stats: { intellect: 20, autonomy: 2, memory: 2, speed: 2, reach: 2 }, sec: { longterm: 1, research: 1, writing: 1, specialty: 1, compatibility: 1 }, use_when: [] },
    ],
    helm: [
      { id: "h/one", name: "Helm1", rarity: "magic", stats: { intellect: 5, autonomy: 5, memory: 5, speed: 5, reach: 5 }, sec: { longterm: 3, research: 3, writing: 3, specialty: 3, compatibility: 3 }, use_when: [] },
    ],
    belt: [
      { id: "a/cheap", name: "Cheap (belt copy)", rarity: "common", price: 10, stats: { intellect: 20, autonomy: 2, memory: 2, speed: 2, reach: 2 }, sec: { longterm: 1, research: 1, writing: 1, specialty: 1, compatibility: 1 }, use_when: [] },
      { id: "b/util1", name: "Util1", rarity: "common", price: 5, stats: { intellect: 1, autonomy: 1, memory: 1, speed: 1, reach: 1 }, sec: {}, use_when: [] },
      { id: "b/util2", name: "Util2", rarity: "common", price: 7, stats: { intellect: 2, autonomy: 2, memory: 2, speed: 2, reach: 2 }, sec: {}, use_when: [] },
    ],
  },
  profiles: [
    { id: "test", name: "Test", core: ["reasoning", "cost"], focus: { reasoning: 1 } },
    { id: "thrifty", name: "Thrifty", core: ["cost"], focus: {} },
  ],
} as unknown as Catalog;

describe("maxPools (synthetic, hand-computed)", () => {
  it("pools = BASE + best per plane + top-3 belt; cost pool = priciest weapon + top-3 belt prices", () => {
    const p = maxPools(synth);
    expect(p.core).toEqual({ reasoning: 73, agency: 19, memory: 19, speed: 19, cost: 112 });
    expect(p.sec).toEqual({ longterm: 5, research: 5, writing: 5, specialty: 5, compatibility: 14 });
    expect(p.maxCost).toBe(90);
  });
});

describe("display + directions (synthetic)", () => {
  it("COST row shows UNSPENT value (pool - raw), other rows raw", () => {
    const p = maxPools(synth);
    const rows = statRows(synth, p, computeTotals(synth, equip(emptyLoadout(synth), "weapon", "a/strong")));
    const cost = rows.find(r => r.axis === "cost")!;
    const reasoning = rows.find(r => r.axis === "reasoning")!;
    expect(cost.raw).toBe(90);
    expect(cost.value).toBe(22); // 112 - 90
    expect(cost.pct).toBeCloseTo(22 / 112, 6);
    expect(reasoning.value).toBe(45); // 5 + 40
    expect(reasoning.pct).toBeCloseTo(45 / 73, 6);
  });

  it("equipping moves reasoning UP and displayed cost DOWN", () => {
    const p = maxPools(synth);
    const empty = computeTotals(synth, emptyLoadout(synth));
    const strong = computeTotals(synth, equip(emptyLoadout(synth), "weapon", "a/strong"));
    const d = scoreDirections(synth, p, empty, strong);
    expect(d.reasoning).toBe("up");
    expect(d.cost).toBe("down"); // 112 unspent -> 22
    expect(d.longterm).toBe("up");
    expect(Object.values(scoreDirections(synth, p, strong, strong)).every(x => x === "flat")).toBe(true);
  });
});

describe("BIS oracle (synthetic + real)", () => {
  it("weights = (0.25 + focus) * 1.5-if-core, cost negated", () => {
    const w = profileWeights(synth, "test");
    expect(w.reasoning).toBeCloseTo(1.875, 6);
    expect(w.cost).toBeCloseTo(-0.375, 6);
    expect(w.agency).toBeCloseTo(0.25, 6);
    expect(w.compatibility).toBeCloseTo(0.25, 6);
  });

  it("the reasoning-heavy profile picks STRONG; the cost-only profile picks CHEAP (inversion bites)", () => {
    expect(bestPerSlot(synth, "test").weapon).toBe("a/strong");
    expect(bestPerSlot(synth, "thrifty").weapon).toBe("a/cheap");
    // and the scores are what upstream would produce (hand-computed:
    // 75/73 + 0.157895 + 0.2 + 1.25/14 − 0.375)
    const p = maxPools(synth);
    const w = profileWeights(synth, "test");
    expect(bisScoreItem(synth, p, w, synth.items.weapon[0])).toBeCloseTo(1.0995777, 4);
  });

  it("belt recommendations exclude worn gear and rank by score (the dup id lives in both planes)", () => {
    const p = maxPools(synth);
    const st = equip(emptyLoadout(synth), "weapon", "a/strong");
    const recs = beltRecommendations(synth, st, "test", p).map(i => i.id);
    expect(recs).toEqual(["a/cheap", "b/util2", "b/util1"]); // a/strong is not belt-plane anyway
    const st2 = { ...st, gear: { ...st.gear, weapon: "a/cheap" } }; // now a/cheap IS worn
    expect(beltRecommendations(synth, st2, "test", p).map(i => i.id)).toEqual(["b/util2", "b/util1"]);
  });

  it("real catalog: every gear plane gets a best, in-plane, deterministically", () => {
    const b1 = bestPerSlot(catalog);
    const b2 = bestPerSlot(catalog);
    for (const s of catalog.slots.filter(x => x.id !== "belt")) {
      expect(b1[s.id], `best of ${s.id}`).not.toBe(null);
      expect(b1[s.id]).toBe(b2[s.id]);
      expect((catalog.items[s.id] ?? []).some(i => i.id === b1[s.id]), `${s.id} best is in-plane`).toBe(true);
    }
    const recs = beltRecommendations(catalog, emptyLoadout(catalog));
    expect(recs.length).toBeLessThanOrEqual(3);
    expect(recs.every(r => (catalog.items.belt ?? []).some(i => i.id === r.id))).toBe(true);
  });
});

describe("radarGeometry", () => {
  it("one vertex per core axis; empty build: COST rings full (nothing spent), the rest sit at BASE", () => {
    const pools = maxPools(catalog);
    const g = radarGeometry(catalog, pools, computeTotals(catalog, emptyLoadout(catalog)));
    expect(g.vertices.map(v => v.axis)).toEqual(Object.keys(catalog.statAxes.core));
    expect(g.outer).toHaveLength(5);
    expect(g.ring.split(" ")).toHaveLength(5);
    const cost = g.vertices.find(v => v.axis === "cost")!;
    expect(cost.pct).toBe(1);
    expect(Math.hypot(cost.x - g.cx, cost.y - g.cy)).toBeCloseTo(g.radius, 1);
    for (const v of g.vertices) {
      expect(Number.isFinite(v.x) && Number.isFinite(v.y)).toBe(true);
      expect(Math.hypot(v.x - g.cx, v.y - g.cy)).toBeLessThanOrEqual(g.radius + 0.001);
    }
    const reasoning = g.vertices.find(v => v.axis === "reasoning")!;
    expect(reasoning.pct).toBeLessThan(0.2); // BASE 5 over a pool of dozens
  });

  it("equipping a strong model stretches REASONING toward the ring", () => {
    const pools = maxPools(catalog);
    const empty = radarGeometry(catalog, pools, computeTotals(catalog, emptyLoadout(catalog)));
    const built = radarGeometry(catalog, pools, computeTotals(catalog, equip(emptyLoadout(catalog), "weapon", catalog.items.weapon[0].id)));
    const dist = (g: typeof empty, axis: string) => {
      const v = g.vertices.find(x => x.axis === axis)!;
      return Math.hypot(v.x - g.cx, v.y - g.cy);
    };
    expect(dist(built, "reasoning")).toBeGreaterThan(dist(empty, "reasoning"));
  });
});
