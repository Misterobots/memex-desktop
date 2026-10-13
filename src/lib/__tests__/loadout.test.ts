// @vitest-environment jsdom
/**
 * B1 + B2 tests: the loadout reducer is pure, total, and honest about wrong
 * paths; the stash helpers never mutate and refuse a full belt visibly.
 */
import { describe, expect, it } from "vitest";
import { loadCatalog } from "../catalog";
import {
  emptyLoadout, equip, equipBelt, equippedCount, freeBeltFrame,
  itemById, monogram, parseStashKey, rarityClass, stashItem, stashKey,
  toggleStash, equipFromStash,
} from "../loadout";

const { catalog } = loadCatalog();
if (!catalog) throw new Error("catalog asset must parse for these tests");

describe("emptyLoadout", () => {
  it("covers every gear slot exactly once, belt is 3 empty frames", () => {
    const st = emptyLoadout(catalog);
    const gearSlots = catalog.slots.filter(s => s.id !== "belt").map(s => s.id).sort();
    expect(Object.keys(st.gear).sort()).toEqual(gearSlots);
    expect(Object.values(st.gear)).toEqual(gearSlots.map(() => null));
    expect(st.belt).toEqual([null, null, null]);
    expect(equippedCount(st)).toBe(0);
  });
});

describe("equip / unequip", () => {
  const first = catalog.items.weapon[0];
  const second = catalog.items.weapon[1];

  it("equips without touching the previous state (pure)", () => {
    const a = emptyLoadout(catalog);
    const b = equip(a, "weapon", first.id);
    expect(a.gear.weapon).toBe(null);
    expect(b.gear.weapon).toBe(first.id);
    expect(b).not.toBe(a);
  });

  it("replacing one item for another touches only that slot", () => {
    const amulet = catalog.items.amulet[0];
    let st = equip(emptyLoadout(catalog), "weapon", first.id);
    st = equip(st, "amulet", amulet.id);
    st = equip(st, "weapon", second.id);
    expect(st.gear.weapon).toBe(second.id);
    expect(st.gear.amulet).toBe(amulet.id);
    expect(equippedCount(st)).toBe(2);
  });

  it("unequip is equip(null); count follows", () => {
    const st = equip(equip(emptyLoadout(catalog), "weapon", first.id), "weapon", null);
    expect(st.gear.weapon).toBe(null);
    expect(equippedCount(st)).toBe(0);
  });

  it("wrong paths are no-ops, not crashes: belt via equip, unknown slot", () => {
    const a = emptyLoadout(catalog);
    expect(equip(a, "belt", first.id)).toBe(a);
    expect(equip(a, "nosuchslot", first.id)).toBe(a);
  });

  it("belt frames are independent and bounds-honest", () => {
    let st = equipBelt(emptyLoadout(catalog), 0, first.id);
    st = equipBelt(st, 2, second.id);
    expect(st.belt).toEqual([first.id, null, second.id]);
    expect(equipBelt(st, 5, first.id)).toBe(st);
    expect(equipBelt(st, -1, first.id)).toBe(st);
    expect(equippedCount(st)).toBe(2);
  });
});

describe("display helpers", () => {
  it("itemById resolves within the slot plane and never across it", () => {
    const w = catalog.items.weapon[0];
    expect(itemById(catalog, "weapon", w.id)?.id).toBe(w.id);
    expect(itemById(catalog, "amulet", w.id)).toBe(null);
    expect(itemById(catalog, "weapon", null)).toBe(null);
  });

  it("monogram prefers the catalog mono: icon, falls back to initials", () => {
    const withIcon = Object.values(catalog.items).flat().find(i => i.icon?.startsWith("mono:"));
    if (withIcon?.icon) expect(monogram(withIcon)).toBe(withIcon.icon.slice(5, 7).toUpperCase());
    expect(monogram({ id: "a/b", name: "Deepseek V3", rarity: "rare", stats: {}, use_when: [] })).toBe("DV");
  });

  it("rarity maps to a Memex signal class, unknown rarities degrade to common", () => {
    expect(rarityClass("mythic")).toContain("border-red");
    expect(rarityClass("nonsense")).toBe(rarityClass("common"));
  });
});

describe("stash + plane-qualified keys (B2)", () => {
  // The catalog reuses item ids ACROSS planes (deepseek-ai/DeepSeek-V3 sits in
  // both weapon and belt), so a bare id has no home slot — stash keys qualify.
  const dupId = "deepseek-ai/DeepSeek-V3";

  it("the cross-plane duplicate the design must survive really exists in the asset", () => {
    expect(catalog.items.weapon.some(i => i.id === dupId)).toBe(true);
    expect(catalog.items.belt.some(i => i.id === dupId)).toBe(true);
  });

  it("stashKey/parseStashKey round-trip; resolution is plane-scoped, never first-match", () => {
    expect(parseStashKey(stashKey("belt", dupId))).toEqual({ slotId: "belt", itemId: dupId });
    expect(stashItem(catalog, stashKey("belt", dupId))?.slotId).toBe("belt");
    expect(stashItem(catalog, stashKey("weapon", dupId))?.slotId).toBe("weapon");
    expect(stashItem(catalog, "nosuchslot:" + dupId)).toBe(null);
    expect(stashItem(catalog, stashKey("belt", "no/such-item"))).toBe(null);
  });

  it("toggleStash appends/removes without touching the input array", () => {
    const a: string[] = [];
    const b = toggleStash(a, "weapon:x");
    expect(b).toEqual(["weapon:x"]);
    expect(a).toEqual([]);
    expect(toggleStash(b, "weapon:x")).toEqual([]);
    expect(toggleStash(b, "belt:y")).toEqual(["weapon:x", "belt:y"]);
  });

  it("equipFromStash equips into the held plane and consumes the stash entry", () => {
    const w = catalog.items.weapon[0];
    const key = stashKey("weapon", w.id);
    const st = emptyLoadout(catalog);
    const r = equipFromStash(st, [key], catalog, key);
    expect(r).not.toBe(null);
    expect(r!.state.gear.weapon).toBe(w.id);
    expect(r!.stash).toEqual([]);
    expect(st.gear.weapon).toBe(null); // the input state is never touched
  });

  it("a belt-held duplicate equips into the belt, NOT the weapon slot (regression)", () => {
    const key = stashKey("belt", dupId);
    const st = emptyLoadout(catalog);
    const r = equipFromStash(st, [key], catalog, key);
    expect(r!.state.belt[0]).toBe(dupId);
    expect(r!.state.gear.weapon).toBe(null); // the bug this guards: first-plane-match landed it in weapon
  });

  it("belt items fill the first free frame; a full belt refuses with null", () => {
    expect(catalog.items.belt.length).toBeGreaterThanOrEqual(4);
    const [b0, b1, b2, b3] = catalog.items.belt;

    let st = emptyLoadout(catalog);
    st = equipBelt(st, 0, b1.id);
    st = equipBelt(st, 1, b2.id);
    st = equipBelt(st, 2, b3.id);
    expect(freeBeltFrame(st)).toBe(-1);
    const refused = equipFromStash(st, [stashKey("belt", b0.id)], catalog, stashKey("belt", b0.id));
    expect(refused).toBe(null); // no silent eviction; the view surfaces the refusal
  });
});
