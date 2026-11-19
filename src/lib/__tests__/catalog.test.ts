// @vitest-environment jsdom
/**
 * B0 tests for the catalog asset + loader (MEMEX_LOADOUT_PLAN.md).
 * The asset under test is EXTRACTED from the fork (provenance in its own header),
 * not hand-authored; these tests assert the extraction is honest and the loader
 * refuses broken shapes by path.
 */
import { describe, expect, it } from "vitest";
import raw from "../catalog/unfurl-catalog.json";
import { parseCatalog, loadCatalog, catalogStats, itemUrl, CATALOG_FORMAT } from "../catalog";

describe("catalog asset (extracted)", () => {
  const { catalog, error } = loadCatalog();
  it("parses with no error", () => {
    expect(error).toBe(null);
    expect(catalog).not.toBe(null);
  });

  it("carries provenance to a fork commit", () => {
    if (!catalog) return;
    expect(catalog.format).toBe(CATALOG_FORMAT);
    expect(catalog.provenance.forkCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(catalog.provenance.upstreamDataVersion).toBe(76);
  });

  it("holds the full curated set: 267 items across 12 slots, real repos", () => {
    if (!catalog) return;
    const s = catalogStats(catalog);
    expect(s.items).toBe(267);
    expect(Object.keys(s.bySlot)).toHaveLength(12);
    for (const list of Object.values(catalog.items)) {
      for (const it of list) {
        expect(itemUrl(it)).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
        expect(it.rarity).toBeTruthy();
      }
    }
  });

  it("every slot's items match the slot's declared category plane", () => {
    if (!catalog) return;
    const catOfSlot = new Map(catalog.slots.map(sl => [sl.id, sl.cat]));
    const validCats = new Set(["models", "skills", "tools", "plugins"]);
    for (const [slotId, list] of Object.entries(catalog.items)) {
      const cat = catOfSlot.get(slotId);
      expect(cat, `slot ${slotId} must exist in slots[]`).toBeTruthy();
      expect(validCats.has(cat!), `slot ${slotId} cat ${cat}`).toBe(true);
      expect(list.length).toBeGreaterThan(0);
    }
  });

  it("rarity + stat axes are present for the display layer", () => {
    if (!catalog) return;
    expect(Object.keys(catalog.rarityLabels).length).toBe(6);
    // Axes as the UPSTREAM curator defined them (cost is a core axis, not flavor):
    expect(Object.keys(catalog.statAxes.core).sort()).toEqual(["agency", "cost", "memory", "reasoning", "speed"]);
    expect(Object.keys(catalog.statAxes.secondary).length).toBeGreaterThanOrEqual(4);
  });

  it("profiles carry a starter build shape", () => {
    if (!catalog) return;
    expect(catalog.profiles.length).toBeGreaterThan(0);
    expect(catalog.profiles[0].id).toBeTruthy();
  });
});

describe("parseCatalog refusals (path-named, synthetic on purpose)", () => {
  it("rejects a foreign format", () => {
    const r = parseCatalog({ ...structuredClone(raw), format: "unfurl-catalog/999" });
    expect(!r.ok && r.error).toContain("unfurl-catalog/999");
  });
  it("names the exact broken item path", () => {
    const broken = structuredClone(raw) as { items: Record<string, Record<string, unknown>[]> };
    delete broken.items.weapon[0].name;
    const r = parseCatalog(broken);
    expect(!r.ok && r.error).toContain("items.weapon[0].name");
  });
  it("requires provenance", () => {
    const noProv = { ...structuredClone(raw) };
    delete (noProv as Record<string, unknown>).provenance;
    const r = parseCatalog(noProv);
    expect(!r.ok && r.error).toContain("provenance.forkCommit");
  });
});
