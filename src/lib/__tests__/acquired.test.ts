import { describe, expect, it } from "vitest";
import { loadCatalog } from "../catalog";
import { skillSlug } from "../buildsheet";
import { UNKNOWN_ENV, availabilityOf, summarize, type AcquiredEnv } from "../acquired";

const catalog = loadCatalog().catalog!;
const model = catalog.items.weapon![0]!.id;
const skillSlot = catalog.slots.find(s => s.cat === "skills")!.id;
const skill = catalog.items[skillSlot]![0]!.id;
const toolSlot = catalog.slots.find(s => s.cat === "tools")!.id;
const tool = catalog.items[toolSlot]![0]!.id;

const env = (over: Partial<AcquiredEnv> = {}): AcquiredEnv => ({ engineModels: [], skillSlugs: new Set(), ...over });

describe("availability", () => {
  it("a model is ready only when an engine serves it exactly", () => {
    expect(availabilityOf(catalog, "weapon", model, env())).toBe("not-acquired");
    expect(availabilityOf(catalog, "weapon", model, env({ engineModels: [{ engine: "ollama", model: `${model}:latest` }] }))).toBe("ready");
    // a near-name is not a match: repo ids are never mapped to tags by guesswork
    expect(availabilityOf(catalog, "weapon", model, env({ engineModels: [{ engine: "ollama", model: `${model}-other` }] }))).toBe("not-acquired");
  });

  it("a skill is ready when its SKILL.md folder exists", () => {
    expect(availabilityOf(catalog, skillSlot, skill, env())).toBe("not-acquired");
    expect(availabilityOf(catalog, skillSlot, skill, env({ skillSlugs: new Set([skillSlug(skill)]) }))).toBe("ready");
  });

  it("tools and plugins are manual: the app cannot see whether they are installed", () => {
    expect(availabilityOf(catalog, toolSlot, tool, env())).toBe("manual");
    expect(availabilityOf(catalog, toolSlot, tool, UNKNOWN_ENV)).toBe("manual");
  });

  it("an unreadable source is unknown, never 'not acquired'", () => {
    expect(availabilityOf(catalog, "weapon", model, UNKNOWN_ENV)).toBe("unknown");
    expect(availabilityOf(catalog, skillSlot, skill, UNKNOWN_ENV)).toBe("unknown");
    expect(availabilityOf(catalog, "weapon", model, env({ engineModels: null }))).toBe("unknown");
  });

  it("tells 'was here, now gone' apart from 'never fetched' using the ledger", () => {
    const at = "2026-10-06T00:00:00Z";
    const skillLedger = { [skill]: { kind: "skill" as const, repo: skill, sha: "a".repeat(40), dir: "", folder: skillSlug(skill), at } };
    expect(availabilityOf(catalog, skillSlot, skill, env(), skillLedger)).toBe("missing");
    expect(availabilityOf(catalog, skillSlot, skill, env({ skillSlugs: new Set([skillSlug(skill)]) }), skillLedger)).toBe("ready");
    expect(availabilityOf(catalog, skillSlot, skill, env(), {})).toBe("not-acquired");

    const modelLedger = { [model]: { kind: "model" as const, engine: "ollama", model: "my-tag:latest", at } };
    expect(availabilityOf(catalog, "weapon", model, env(), modelLedger)).toBe("missing");
    // acquired under a different tag than the repo id, and still served: ready
    expect(availabilityOf(catalog, "weapon", model, env({ engineModels: [{ engine: "ollama", model: "my-tag:latest" }] }), modelLedger)).toBe("ready");
    // the same tag on a different engine is not the recorded location
    expect(availabilityOf(catalog, "weapon", model, env({ engineModels: [{ engine: "other", model: "my-tag:latest" }] }), modelLedger)).toBe("missing");
  });

  it("an unreadable source is still unknown even when the ledger says it was acquired", () => {
    const ledger = { [model]: { kind: "model" as const, engine: "ollama", model: "x", at: "t" } };
    expect(availabilityOf(catalog, "weapon", model, UNKNOWN_ENV, ledger)).toBe("unknown");
  });

  it("finds a collection skill installed as slug--name", () => {
    expect(availabilityOf(catalog, skillSlot, skill, env({ skillSlugs: new Set([`${skillSlug(skill)}--pdf`]) }))).toBe("ready");
  });

  it("summarizes what a build would cost", () => {
    const e = env({ engineModels: [{ engine: "ollama", model }], skillSlugs: new Set() });
    const s = summarize(catalog, [
      { slotId: "weapon", itemId: model }, { slotId: skillSlot, itemId: skill }, { slotId: toolSlot, itemId: tool },
    ], e);
    expect(s).toEqual({ ready: 1, toAcquire: 1, missing: 0, manual: 1, unknown: 0 });
  });
});
