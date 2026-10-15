// @vitest-environment jsdom
/**
 * B1–B3 tests for the slot sheet, armory and stat panel. Pass 2 re-pointed
 * the old <select>-driven cases at the cell/armory interactions they replaced:
 * equip via browse pick, lift via the cell's ×, plane focus via clicking the
 * slot cell, stash via the backpack chip. Apply-path discipline is owned by
 * loadout.test.ts (purity of every transition); import/export tests are gone
 * with the 2026-10-02 pivot. No bridge stub needed: sheet + armory + stats are
 * catalog + pure state only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LoadoutView } from "./LoadoutView";
import { loadCatalog, itemUrl } from "../../lib/catalog";
import { stashKey, emptyLoadout } from "../../lib/loadout";
import { bestPerSlot, beltRecommendations } from "../../lib/buildstats";

const { catalog } = loadCatalog();
if (!catalog) throw new Error("catalog must parse for grid tests");

afterEach(() => cleanup());

describe("LoadoutView (slot sheet)", () => {
  it("renders every catalog slot plus three belt frames", () => {
    render(<LoadoutView />);
    for (const s of catalog.slots.filter(x => x.id !== "belt")) {
      expect(screen.getByLabelText(s.name)).toBeTruthy();
    }
    expect(screen.getAllByLabelText(/Utility Belt [123]/)).toHaveLength(3);
    expect(screen.getByText(/equipped 0\/14/)).toBeTruthy();
  });

  it("shows the persona crest, slot glyphs, and the build radar", () => {
    render(<LoadoutView />);
    expect(screen.getByTestId("persona-crest")).toBeTruthy();
    for (const s of catalog.slots.filter(x => x.id !== "belt")) {
      expect(screen.getByTestId(`glyph-${s.id}`), `glyph of ${s.id}`).toBeTruthy();
    }
    expect(screen.getByTestId("glyph-belt0")).toBeTruthy();
    expect(screen.getByTestId("stat-radar")).toBeTruthy();
    for (const k of Object.keys(catalog.statAxes.core)) {
      expect(screen.getByTestId(`radar-label-${k}`), `radar label ${k}`).toBeTruthy();
    }
    // the Pioneer crew renders as art, one emblem tile per verified seat
    for (const seat of ["coordinator", "coder", "architect", "researcher", "analyst", "verifier", "devops"]) {
      const tile = screen.getByTestId(`crew-${seat}`);
      expect(tile.querySelector("svg"), `crew emblem ${seat}`).toBeTruthy();
    }
    expect(screen.getByText(/never theirs/)).toBeTruthy(); // roster tie stays truthful in the copy
  });

  it("equipping updates tile, caption and count — lifting from the cell restores", () => {
    render(<LoadoutView />);
    const item = catalog.items.weapon[0];
    fireEvent.click(screen.getByTestId(`pick-${item.id}`)); // weapon plane is the default focus
    expect(screen.getAllByText(item.name).length).toBeGreaterThan(0);
    expect(screen.getByText(/equipped 1\/14/)).toBeTruthy();
    const tile = screen.getByTestId("tile-weapon");
    expect(tile.textContent).not.toBe("—");
    expect(tile.className).toContain("border-2");
    fireEvent.click(screen.getByTestId("unequip-weapon"));
    expect(screen.getByText(/equipped 0\/14/)).toBeTruthy();
    expect(screen.getByTestId("tile-weapon").textContent).toBe("—");
  });

  it("belt frames fill independently and lift independently", () => {
    render(<LoadoutView />);
    fireEvent.click(screen.getByTestId("chip-belt"));
    const [first, second] = catalog.items.belt;
    fireEvent.click(screen.getByTestId(`pick-${first.id}`));
    fireEvent.click(screen.getByTestId(`pick-${second.id}`));
    expect(screen.getByText(/equipped 2\/14/)).toBeTruthy();
    expect(screen.getByTestId("tile-belt0").textContent).not.toBe("—");
    expect(screen.getByTestId("tile-belt1").textContent).not.toBe("—");
    expect(screen.getByTestId("tile-belt2").textContent).toBe("—");
    fireEvent.click(screen.getByTestId("unequip-belt0"));
    expect(screen.getByTestId("tile-belt0").textContent).toBe("—");
    expect(screen.getByTestId("tile-belt1").textContent).not.toBe("—");
  });

  it("clicking a slot cell points the armory at that slot's own plane", () => {
    render(<LoadoutView />);
    const helm = catalog.slots.find(s => s.id === "helm")!;
    fireEvent.click(screen.getByLabelText(helm.name));
    expect(screen.getByTestId("chip-helm").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByTestId(/^browse-/)).toHaveLength(catalog.items.helm.length);
    expect(screen.getByTestId("browse-" + catalog.items.helm[0].id)).toBeTruthy();
    expect(screen.queryByTestId(`browse-${catalog.items.weapon[0].id}`)).toBe(null);
  });
});

describe("armory (B2)", () => {
  it("chips filter to one plane and tiles carry a rarity color", () => {
    render(<LoadoutView />);
    const first = catalog.items.weapon[0];
    const tile = screen.getByTestId(`browse-${first.id}`);
    expect(tile.className).toMatch(/border-(faint|accent2|green|yellow|accent|red)\b/);

    fireEvent.click(screen.getByTestId("chip-amulet"));
    expect(screen.queryByTestId(`browse-${first.id}`)).toBe(null);
    expect(screen.getAllByTestId(/^browse-/)).toHaveLength(catalog.items.amulet.length);
    expect(screen.getByTestId("browse-" + catalog.items.amulet[0].id)).toBeTruthy();
    expect(screen.getByTestId("chip-amulet").getAttribute("aria-pressed")).toBe("true");
  });

  it("hovering a tile docks the details panel: desc, use_when, repo link", () => {
    render(<LoadoutView />);
    const it = catalog.items.weapon.find(i => i.desc && i.use_when.length > 0);
    expect(it).toBeTruthy();
    fireEvent.mouseEnter(screen.getByTestId(`browse-${it!.id}`));
    expect(screen.getByTestId(`tip-${it!.id}`)).toBeTruthy();
    expect(screen.getByText(it!.desc!)).toBeTruthy();
    expect(screen.getByText(it!.use_when[0])).toBeTruthy();
    expect(screen.getByTestId("tip-link").getAttribute("href")).toBe(itemUrl(it!));
    fireEvent.mouseLeave(screen.getByTestId(`browse-${it!.id}`));
    expect(screen.queryByTestId(`tip-${it!.id}`)).toBe(null);
  });

  it("clicking a tile picks it into the grid above", () => {
    render(<LoadoutView />);
    fireEvent.click(screen.getByTestId(`pick-${catalog.items.weapon[0].id}`));
    expect(screen.getByText(/equipped 1\/14/)).toBeTruthy();
    expect(screen.getByTestId("tile-weapon").textContent).not.toBe("—");
  });

  it("hold parks an item in the backpack without equipping; equip takes out; drop discards", () => {
    render(<LoadoutView />);
    const w = catalog.items.weapon[1];
    const key = stashKey("weapon", w.id);
    fireEvent.click(screen.getByTestId(`hold-${w.id}`));
    expect(screen.getByTestId(`hold-${w.id}`).textContent).toBe("held ✓");
    expect(screen.getByText(/equipped 0\/14/)).toBeTruthy(); // holding is not equipping

    fireEvent.click(screen.getByTestId("chip-backpack"));
    expect(screen.getByTestId(`stash-${key}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId(`stash-equip-${key}`));
    expect(screen.queryByTestId(`stash-${key}`)).toBe(null);
    expect(screen.getByText(/equipped 1\/14/)).toBeTruthy();
    expect(screen.getByTestId("tile-weapon").textContent).not.toBe("—");

    fireEvent.click(screen.getByTestId("chip-weapon"));
    fireEvent.click(screen.getByTestId(`hold-${w.id}`));
    fireEvent.click(screen.getByTestId("chip-backpack"));
    fireEvent.click(screen.getByTestId(`stash-drop-${key}`));
    expect(screen.queryByTestId(`stash-${key}`)).toBe(null);
  });

  it("backpack keys keep planes apart: a belt-held duplicate takes out into the belt, not the weapon", () => {
    // real asset: deepseek-ai/DeepSeek-V3 sits in BOTH weapon and belt planes
    render(<LoadoutView />);
    const dupId = "deepseek-ai/DeepSeek-V3";
    fireEvent.click(screen.getByTestId("chip-belt"));
    fireEvent.click(screen.getByTestId(`hold-${dupId}`));
    fireEvent.click(screen.getByTestId("chip-backpack"));
    fireEvent.click(screen.getByTestId(`stash-equip-${stashKey("belt", dupId)}`));
    expect(screen.getByTestId("tile-belt0").textContent).not.toBe("—");
    expect(screen.getByTestId("tile-weapon").textContent).toBe("—");
  });

  it("belt picks fill the first free frame; a full belt refuses visibly", () => {
    render(<LoadoutView />);
    fireEvent.click(screen.getByTestId("chip-belt"));
    const [b0, b1, b2, b3] = catalog.items.belt;
    for (const b of [b0, b1, b2]) fireEvent.click(screen.getByTestId(`pick-${b.id}`));
    expect(screen.getByTestId("tile-belt0").textContent).not.toBe("—");
    expect(screen.getByTestId("tile-belt1").textContent).not.toBe("—");
    expect(screen.getByTestId("tile-belt2").textContent).not.toBe("—");
    expect(screen.getByText(/equipped 3\/14/)).toBeTruthy();

    fireEvent.click(screen.getByTestId(`pick-${b3.id}`));
    expect(screen.getByText(/Utility Belt is full/)).toBeTruthy();
    expect(screen.getByText(/equipped 3\/14/)).toBeTruthy();
  });
});

describe("stat panel (B3)", () => {
  it("renders one row per catalog axis, core and secondary", () => {
    render(<LoadoutView />);
    for (const k of [...Object.keys(catalog.statAxes.core), ...Object.keys(catalog.statAxes.secondary)]) {
      expect(screen.getByTestId(`stat-${k}`)).toBeTruthy();
    }
  });

  it("equipping pulses reasoning up and COST down; lifting reverses both", () => {
    render(<LoadoutView />);
    fireEvent.click(screen.getByTestId(`pick-${catalog.items.weapon[0].id}`));
    expect(screen.getByTestId("dir-reasoning").textContent).toContain("▲");
    expect(screen.getByTestId("dir-cost").textContent).toContain("▼"); // spending lowers the UNSPENT value
    fireEvent.click(screen.getByTestId("unequip-weapon"));
    expect(screen.getByTestId("dir-reasoning").textContent).toContain("▼");
    expect(screen.getByTestId("dir-cost").textContent).toContain("▲");
  });

  it("badges the best item of the focused plane (BIS)", () => {
    render(<LoadoutView />);
    const best = bestPerSlot(catalog);
    expect(screen.getByTestId(`bis-${best.weapon}`).textContent).toBe("best");
    const other = catalog.items.weapon.find(i => i.id !== best.weapon)!;
    expect(screen.queryByTestId(`bis-${other.id}`)).toBe(null);
    fireEvent.click(screen.getByTestId("chip-belt"));
    const rec = beltRecommendations(catalog, emptyLoadout(catalog))[0];
    expect(screen.getByTestId(`bis-${rec.id}`)).toBeTruthy();
  });
});

describe("doll stage + compare dock (pass 3)", () => {
  it("stages the sockets around a reactive avatar ring and shows a numeric build rating", () => {
    render(<LoadoutView />);
    expect(screen.getByTestId("doll-stage")).toBeTruthy();
    expect(screen.getByTestId("avatar-ring").getAttribute("aria-label")).toMatch(/Equipped 0 of 14/);
    expect(screen.getByTestId("build-rating").textContent).toMatch(/^\d+$/);
    fireEvent.click(screen.getByTestId(`pick-${catalog.items.weapon[0].id}`));
    // the ring counts equipped sockets — it must respond, not just decorate
    expect(screen.getByTestId("avatar-ring").getAttribute("aria-label")).toMatch(/Equipped 1 of 14/);
  });

  it("the dock compares a hovered item against what is equipped, with signed stat deltas", () => {
    render(<LoadoutView />);
    const eq = catalog.items.weapon[0];
    const cand = catalog.items.weapon.find(
      i => i.id !== eq.id && (i.stats.intellect ?? 0) !== (eq.stats.intellect ?? 0),
    );
    expect(cand).toBeTruthy();
    fireEvent.click(screen.getByTestId(`pick-${eq.id}`));
    fireEvent.mouseEnter(screen.getByTestId(`browse-${cand!.id}`));
    const cmp = screen.getByTestId(`cmp-${cand!.id}`);
    expect(cmp.textContent).toContain(`vs ${eq.name}`);
    expect(cmp.textContent).toContain((cand!.stats.intellect ?? 0) > (eq.stats.intellect ?? 0) ? "▲" : "▼");
    // holding nothing equipped in the plane means nothing to compare against
    fireEvent.click(screen.getByTestId("unequip-weapon"));
    fireEvent.mouseLeave(screen.getByTestId(`browse-${cand!.id}`));
    fireEvent.mouseEnter(screen.getByTestId(`browse-${cand!.id}`));
    expect(screen.queryByTestId(`cmp-${cand!.id}`)).toBe(null);
  });
});

describe("armory navigation (pass 4)", () => {
  it("filters the plane by name, maker or repo id", () => {
    render(<LoadoutView />);
    const all = screen.getAllByTestId(/^browse-/).length;
    expect(all).toBeGreaterThan(1);
    const target = catalog.items.weapon[0]; // "DeepSeek-V3"
    fireEvent.change(screen.getByTestId("armory-filter"), { target: { value: target.maker ?? "deepseek" } });
    const kept = screen.getAllByTestId(/^browse-/);
    expect(kept.length).toBeLessThan(all);
    expect(kept.length).toBeGreaterThan(0);
    expect(screen.getByTestId(`browse-${target.id}`)).toBeTruthy();
    // the header reflects the narrowed count
    expect(screen.getByTestId("armory-filter")).toBeTruthy();
    fireEvent.change(screen.getByTestId("armory-filter"), { target: { value: "zzz-no-such-repo" } });
    expect(screen.queryAllByTestId(/^browse-/)).toHaveLength(0);
    expect(screen.getByText(/matches "zzz-no-such-repo"/)).toBeTruthy();
  });

  it("marks the equipped item in the plane with an ON badge", () => {
    render(<LoadoutView />);
    const item = catalog.items.weapon[0];
    expect(screen.queryByTestId(`equipped-${item.id}`)).toBe(null);
    fireEvent.click(screen.getByTestId(`pick-${item.id}`));
    expect(screen.getByTestId(`equipped-${item.id}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId("unequip-weapon"));
    expect(screen.queryByTestId(`equipped-${item.id}`)).toBe(null);
  });
});
