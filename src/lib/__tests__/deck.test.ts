import { describe, expect, it } from "vitest";
import fixture from "./fixtures/deck-build-v1.json";
import { loadCatalog } from "../catalog";
import { equip, equipBelt } from "../loadout";
import {
  BUILD_FORMAT, buildFromLoadout, createBuild, duplicateBuild, equippedIn, isSafeBuildId, loadoutFromBuild, parseBuild,
} from "../deck";

const cat = loadCatalog().catalog!;

describe("agent-build/1", () => {
  it("accepts the pinned fixture", () => {
    const r = parseBuild(fixture);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.build.name).toBe("The Generalist");
      expect(r.build.seat).toBe("coordinator");
    }
  });

  it("refuses with path-named errors and repairs nothing", () => {
    const r = parseBuild({ ...fixture, format: "agent-build/9", id: "../x", gear: { weapon: 4, belt: "no" } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map(i => i.path).sort()).toEqual(["format", "gear.belt", "gear.weapon", "id"]);
    expect(parseBuild("nope")).toMatchObject({ ok: false });
  });

  it("only allows ids that cannot address a path", () => {
    for (const bad of ["", "../x", "a/b", "a\\b", ".hidden", "a..b", "x".repeat(81), 3 as unknown as string]) {
      expect(isSafeBuildId(bad)).toBe(false);
    }
    expect(isSafeBuildId("build-2026-10-06-abc12")).toBe(true);
  });

  it("keeps fields it has never heard of", () => {
    const r = parseBuild({ ...fixture, futureField: { a: 1 } });
    expect(r.ok && r.build.futureField).toEqual({ a: 1 });
  });
});

describe("grid <-> build", () => {
  it("round-trips equipped gear and belt", () => {
    const weapon = cat.items.weapon![0]!.id;
    const beltItem = cat.items.belt![0]!.id;
    const base = createBuild(cat, "A");
    let state = loadoutFromBuild(cat, base).state;
    state = equip(state, "weapon", weapon);
    state = equipBelt(state, 1, beltItem);
    const saved = buildFromLoadout(cat, base, state);
    expect(equippedIn(saved)).toBe(2);
    const back = loadoutFromBuild(cat, saved);
    expect(back.missing).toEqual([]);
    expect(back.state.gear.weapon).toBe(weapon);
    expect(back.state.belt).toEqual([null, beltItem, null]);
  });

  it("reports an item the catalog no longer has instead of silently emptying the slot", () => {
    const build = { ...createBuild(cat, "A"), gear: { weapon: "gone/repo", belt: [null, null, null] } };
    const r = loadoutFromBuild(cat, build);
    expect(r.state.gear.weapon).toBeNull();
    expect(r.missing).toEqual(["weapon: gone/repo"]);
  });

  it("loads the fixture's real catalog ids", () => {
    const r = parseBuild(fixture);
    if (!r.ok) throw new Error("fixture invalid");
    expect(loadoutFromBuild(cat, r.build).missing).toEqual([]);
  });
});

describe("duplicate", () => {
  it("gets a new id and name, the same gear, and shares nothing", () => {
    const base = createBuild(cat, "Scout", 1000, "build-a");
    const a = buildFromLoadout(cat, base, equip(loadoutFromBuild(cat, base).state, "weapon", cat.items.weapon![0]!.id));
    const b = duplicateBuild({ ...a, seat: "coder" }, 2000, "build-b");
    expect(b.id).toBe("build-b");
    expect(b.name).toBe("Scout (copy)");
    expect(b.seat).toBeNull(); // a seat is held by one build at a time (C2)
    expect(b.gear).toEqual(a.gear);
    expect(b.gear).not.toBe(a.gear);
    expect(a.format).toBe(BUILD_FORMAT);
  });
});

describe("acquisition ledger", () => {
  const at = "2026-10-06T00:00:00Z";
  const skill = { kind: "skill", repo: "o/r", sha: "a".repeat(40), dir: "skills/x", folder: "o-r", at };
  const model = { kind: "model", engine: "ollama", model: "qwen3:8b", at };

  it("accepts and keeps a valid ledger", () => {
    const r = parseBuild({ ...fixture, acquired: { "o/r": skill, "x/y": model } });
    expect(r.ok && r.build.acquired).toEqual({ "o/r": skill, "x/y": model });
  });

  it("is optional: a build with none still parses", () => {
    const r = parseBuild(fixture);
    expect(r.ok && r.build.acquired).toBeUndefined();
  });

  it("refuses a malformed record with the path of the bad field", () => {
    const r = parseBuild({ ...fixture, acquired: { "o/r": { ...skill, sha: "" }, "x/y": { kind: "gadget" }, "z/z": { ...model, engine: 3 } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map(i => i.path).sort()).toEqual(["acquired.o/r.sha", "acquired.x/y.kind", "acquired.z/z.engine"]);
    expect(parseBuild({ ...fixture, acquired: [] })).toMatchObject({ ok: false });
  });

  it("survives a grid edit and a duplicate", () => {
    const base = { ...createBuild(cat, "A", 1000, "build-a"), acquired: { "o/r": skill } } as ReturnType<typeof createBuild>;
    const edited = buildFromLoadout(cat, base, loadoutFromBuild(cat, base).state);
    expect(edited.acquired).toEqual({ "o/r": skill });
    const copy = duplicateBuild(edited, 2000, "build-b");
    expect(copy.acquired).toEqual({ "o/r": skill });
    expect(copy.acquired).not.toBe(edited.acquired);
  });
});
