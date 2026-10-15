// @vitest-environment jsdom
/**
 * B4 tests: the grid -> plan adapter. Apply semantics themselves stay pinned
 * in buildsheet.test.ts (same planApply, unchanged) — these cover the one new
 * decision (categoryOf by home plane), the sheet shape/order, and that a
 * grid-driven plan passes the REAL validateRouting and never writes an
 * engine-unmatched MODEL without an explicit override.
 */
import { describe, expect, it } from "vitest";
import { loadCatalog, type Catalog } from "../catalog";
import { emptyLoadout, equip, equipBelt } from "../loadout";
import { validateRouting, type RoutingConfig } from "../../../electron/routing-config";
import { categoryOf, planLoadout, sheetFromLoadout } from "../loadoutapply";
import { skillSlug } from "../buildsheet";

const { catalog } = loadCatalog();
if (!catalog) throw new Error("catalog asset must parse for these tests");

/** Mirrors the owner's live config.json shape (validator-legal engine entry). */
const LIVE: RoutingConfig = {
  runStyle: "multi",
  engines: { ollama: { kind: "ollama", baseUrl: "http://[::1]:11434" } },
  routing: { default: { engine: "ollama", model: "qwen3:8b" } },
};

describe("categoryOf", () => {
  it("real asset: plane cat decides gear; belt copies resolve to their home plane", () => {
    expect(categoryOf(catalog, "weapon", catalog.items.weapon[0].id)).toBe("MODEL");
    expect(categoryOf(catalog, "chest", catalog.items.chest[0].id)).toBe("SKILL");
    expect(categoryOf(catalog, "gloves", catalog.items.gloves[0].id)).toBe("TOOL");
    expect(categoryOf(catalog, "amulet", catalog.items.amulet[0].id)).toBe("PLUGIN");
    // the famous cross-plane copy: belt-held DeepSeek-V3 is a MODEL (home: weapon)
    expect(categoryOf(catalog, "belt", "deepseek-ai/DeepSeek-V3")).toBe("MODEL");
  });

  // synthetic: the ONLY way to produce belt-only / disagreeing homes (v76 has neither)
  const s = (id: string, cat: string) => ({ id, cat });
  const item = (id: string) => ({ id, name: id, rarity: "common", stats: {}, use_when: [] });
  const synth = {
    slots: [s("weapon", "models"), s("defense", "plugins"), s("belt", "utility")],
    items: {
      weapon: [item("m/both")],
      defense: [item("m/both")], // disagreeing homes: models AND plugins
      belt: [item("m/both"), item("u/beltonly")],
    },
  } as unknown as Catalog;

  it("ambiguous (disagreeing planes) and belt-only homes degrade honestly to ITEM", () => {
    expect(categoryOf(synth, "belt", "m/both")).toBe("ITEM");
    expect(categoryOf(synth, "belt", "u/beltonly")).toBe("ITEM");
  });
});

describe("sheetFromLoadout", () => {
  it("upstream export order: gear planes by slot, then belt frames; empties skipped", () => {
    let st = emptyLoadout(catalog);
    st = equip(st, "chest", catalog.items.chest[0].id);
    st = equip(st, "weapon", "deepseek-ai/DeepSeek-V3");
    st = equipBelt(st, 1, catalog.items.belt[1].id); // frame 0 stays empty
    const sheet = sheetFromLoadout(catalog, st);
    expect(sheet.format).toBe("agent-build-sheet/1");
    expect(sheet.profile.name).toBe(catalog.profiles[0].name);
    expect(sheet.items.map(i => i.slot)).toEqual(["weapon", "chest", "belt"]);
    const v3 = sheet.items[0];
    expect(v3.slotName).toBe("Core Model");
    expect(v3.category).toBe("MODEL");
    expect(v3.repo).toBe("deepseek-ai/DeepSeek-V3");
    expect(v3.url).toMatch(/^https:\/\/github\.com\//);
    expect(v3.why).toBeTruthy(); // item desc flows into `why` -> SKILL.md prose
  });

  it("empty grid -> empty items (a plan with nothing to apply)", () => {
    expect(sheetFromLoadout(catalog, emptyLoadout(catalog)).items).toEqual([]);
  });
});

describe("planLoadout (grid-driven)", () => {
  const served = [{ engine: "ollama", model: "deepseek-ai/DeepSeek-V3:latest" }];

  it("engine-served weapon routes `default`; next passes the REAL validateRouting", () => {
    const st = equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3");
    const plan = planLoadout(catalog, st, LIVE, served);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0].slot).toBe("default");
    expect(plan.changes[0].to).toEqual({ engine: "ollama", model: "deepseek-ai/DeepSeek-V3:latest" });
    expect(plan.changes[0].from).toEqual({ engine: "ollama", model: "qwen3:8b" });
    expect(validateRouting(plan.next)).toEqual([]);
  });

  it("belt MODEL frames land on unfurl.belt1..N (slot names open-ended by contract)", () => {
    let st = equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3");
    st = equipBelt(st, 0, catalog.items.belt[1].id);
    st = equipBelt(st, 2, catalog.items.belt[2].id);
    const models = [...served,
      { engine: "ollama", model: catalog.items.belt[1].id },
      { engine: "ollama", model: catalog.items.belt[2].id + ":q4" }];
    const plan = planLoadout(catalog, st, LIVE, models);
    expect(plan.changes.map(c => c.slot)).toEqual(["default", "unfurl.belt1", "unfurl.belt2"]);
    expect(validateRouting(plan.next)).toEqual([]);
  });

  it("unmatched MODEL produces NO routing change and no silent mapping", () => {
    const st = equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3");
    const plan = planLoadout(catalog, st, LIVE, []); // nothing served
    expect(plan.changes).toHaveLength(0);
    expect(plan.unmatched).toHaveLength(1);
    expect(plan.unmatched[0].slot).toBe("default");
    expect(plan.next.routing.default).toEqual(LIVE.routing.default); // untouched
  });

  it("an explicit override is the only way an unmatched MODEL becomes a routing row", () => {
    const st = equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3");
    const plan = planLoadout(catalog, st, LIVE, [], { default: { engine: "ollama", model: "llama3:8b" } });
    expect(plan.changes[0].to).toEqual({ engine: "ollama", model: "llama3:8b" });
    expect(plan.unmatched).toHaveLength(0);
    expect(validateRouting(plan.next)).toEqual([]);
  });

  it("SKILL items become SKILL.md writes; TOOL/PLUGIN become manual steps", () => {
    let st = emptyLoadout(catalog);
    st = equip(st, "chest", catalog.items.chest[0].id);
    st = equip(st, "gloves", catalog.items.gloves[0].id);
    st = equip(st, "amulet", catalog.items.amulet[0].id);
    const plan = planLoadout(catalog, st, LIVE, []);
    expect(plan.skills).toHaveLength(1);
    expect(plan.skills[0].slug).toBe(skillSlug(catalog.items.chest[0].id));
    expect(plan.skills[0].fileName).toBe("SKILL.md");
    expect(plan.skills[0].content).toContain("https://github.com/" + catalog.items.chest[0].id);
    expect(plan.checklist.map(c => c.item.repo).sort()).toEqual([catalog.items.amulet[0].id, catalog.items.gloves[0].id].sort());
  });
});
