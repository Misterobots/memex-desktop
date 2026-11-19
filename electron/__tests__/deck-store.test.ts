import { describe, expect, it } from "vitest";
import { DeckStore, type DeckFs } from "../deck-store";
import fixture from "../../src/lib/__tests__/fixtures/deck-build-v1.json";

const DIR = "/ud/deck";
const join = (...p: string[]) => p.join("/");

function memoryFs() {
  const files = new Map<string, string>();
  let dirMade = false;
  const fs: DeckFs = {
    mkdir: () => { dirMade = true; },
    readdir: () => [...files.keys()].filter(k => k.startsWith(`${DIR}/`)).map(k => k.slice(DIR.length + 1)),
    readFile: (p) => { const v = files.get(p); if (v === undefined) throw new Error(`ENOENT ${p}`); return v; },
    writeFile: (p, d) => { files.set(p, d); },
    rename: (a, b) => { files.set(b, files.get(a)!); files.delete(a); },
    unlink: (p) => { files.delete(p); },
    exists: (p) => (p === DIR ? dirMade || [...files.keys()].some(k => k.startsWith(`${DIR}/`)) : files.has(p)),
  };
  return { files, fs, store: new DeckStore(DIR, fs, join) };
}

describe("DeckStore", () => {
  it("saves a build as its own file and lists it back, newest first", () => {
    const { store, files } = memoryFs();
    store.save({ ...fixture, id: "a", updatedAt: "2026-10-01T00:00:00Z" });
    store.save({ ...fixture, id: "b", updatedAt: "2026-10-05T00:00:00Z" });
    expect([...files.keys()].sort()).toEqual([`${DIR}/a.json`, `${DIR}/b.json`]); // no stray .tmp left
    expect(store.list().builds.map(b => b.id)).toEqual(["b", "a"]);
  });

  it("saving one build never touches another", () => {
    const { store, files } = memoryFs();
    store.save({ ...fixture, id: "a" });
    const before = files.get(`${DIR}/a.json`);
    store.save({ ...fixture, id: "b", name: "Other" });
    expect(files.get(`${DIR}/a.json`)).toBe(before);
  });

  it("refuses an id that could leave the deck directory", () => {
    const { store, files } = memoryFs();
    for (const id of ["../evil", "a/b", "..", "a\\b"]) {
      expect(() => store.save({ ...fixture, id })).toThrow();
      expect(() => store.remove(id)).toThrow(/outside the deck/);
    }
    expect(files.size).toBe(0);
  });

  it("refuses an invalid build and says where", () => {
    const { store } = memoryFs();
    expect(() => store.save({ ...fixture, id: "a", gear: { weapon: 3 } })).toThrow(/gear\.weapon/);
  });

  it("reports a corrupt or mismatched file as skipped and leaves it on disk", () => {
    const { store, files } = memoryFs();
    store.save({ ...fixture, id: "good" });
    files.set(`${DIR}/broken.json`, "{ not json");
    files.set(`${DIR}/liar.json`, JSON.stringify({ ...fixture, id: "other" }));
    files.set(`${DIR}/wrong.json`, JSON.stringify({ ...fixture, id: "wrong", format: "agent-build/9" }));
    const listing = store.list();
    expect(listing.builds.map(b => b.id)).toEqual(["good"]);
    expect(listing.skipped.map(s => s.file).sort()).toEqual(["broken.json", "liar.json", "wrong.json"]);
    expect(listing.skipped.find(s => s.file === "liar.json")!.reason).toMatch(/does not match the file name/);
    expect(files.has(`${DIR}/broken.json`)).toBe(true);
  });

  it("deletes one build and reports a missing one", () => {
    const { store } = memoryFs();
    store.save({ ...fixture, id: "a" });
    expect(store.remove("a")).toBe(true);
    expect(store.remove("a")).toBe(false);
    expect(store.list().builds).toEqual([]);
  });

  it("keeps unknown fields through a save", () => {
    const { store } = memoryFs();
    store.save({ ...fixture, id: "a", futureField: [1, 2] });
    expect(store.list().builds[0]!.futureField).toEqual([1, 2]);
  });
});
