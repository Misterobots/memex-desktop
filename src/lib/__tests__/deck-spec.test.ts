import { describe, expect, it } from "vitest";
import { DeckStore, type DeckFs } from "../../../electron/deck-store";
import { BUILD_FORMAT, buildToAgentSpec, parseBuild, specIdFor, type AgentBuild } from "../deck-format";
import fixture from "./fixtures/deck-build-v1.json";

describe("agent-build/2 (plan A4)", () => {
  it("reads a v1 build and upgrades it with an empty spec", () => {
    const r = parseBuild(fixture);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.build.format).toBe(BUILD_FORMAT);
    expect(r.build.spec).toEqual({});
    expect(r.build.name).toBe("The Generalist");
  });

  it("refuses a malformed spec by path", () => {
    const r = parseBuild({ ...fixture, spec: { skills: "tdd", tools: { allow: [3] }, expert: { domain: 1 } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map(i => i.path).sort()).toEqual(["spec.expert", "spec.skills", "spec.tools.allow"]);
  });

  it("migrates on save: the store writes v2 and reads it back unchanged", () => {
    const files = new Map<string, string>();
    const fs: DeckFs = {
      mkdir: () => {}, readdir: () => [...files.keys()].map(k => k.split("/").pop()!),
      readFile: p => files.get(p)!, writeFile: (p, d) => { files.set(p, d); },
      rename: (a, b) => { files.set(b, files.get(a)!); files.delete(a); }, unlink: p => { files.delete(p); },
      exists: p => p === "/deck" || files.has(p),
    };
    const store = new DeckStore("/deck", fs, (...p) => p.join("/"));
    const spec = { role: "verifier", guidance: { contract: { never: ["approve unseen work"] }, notes: "" }, skills: ["tdd"] };
    store.save({ ...fixture, spec });
    const saved = JSON.parse(files.get(`/deck/${fixture.id}.json`)!);
    expect(saved.format).toBe("agent-build/2");
    expect(store.list().builds[0]!.spec).toEqual(spec);
  });
});

describe("buildToAgentSpec (AGENT_TEAM_SPEC.md section 7)", () => {
  const build = (over: Partial<AgentBuild> = {}): AgentBuild => {
    const r = parseBuild({ ...fixture, ...over });
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    return r.build;
  };

  it("maps every build field and loses nothing", () => {
    const b = build({ id: "Build.One", futureField: { a: 1 }, persona: "Grace", model: { engine: "ollama", model: "qwen3:14b" },
      spec: { skills: ["tdd"], guidance: { contract: { owns: "the parser" }, notes: "Be brief." }, routingSlot: "code" } });
    const s = buildToAgentSpec(b) as Record<string, any>;
    expect(s).toMatchObject({
      spec: "agent/1", id: "build-one", name: b.name, kind: "coordinator", role: "coordinator", extends: "core:coordinator",
      persona: { pool: [{ name: "Grace" }], assign: "first" }, skills: ["tdd"],
      guidance: { contract: { owns: "the parser" }, notes: "Be brief." },
      model: { routing_slot: "code", pinned: { engine: "ollama", model: "qwen3:14b" }, fallback: "routing" },
    });
    expect(s.builder.gear).toEqual(b.gear);
    expect(s.builder.seat).toBe("coordinator");
    expect(s.builder.extra).toEqual({ futureField: { a: 1 }, original_id: "Build.One" });
  });

  it("an expert never gets write tools and has no base role", () => {
    const s = buildToAgentSpec(build({ spec: { expert: { domain: "tax", charter: "Answer tax questions with sources." } } })) as Record<string, any>;
    expect(s.kind).toBe("expert");
    expect(s.extends).toBeUndefined();
    expect(s.tools.allow).not.toContain("write_file");
    expect(s.expert.domain).toBe("tax");
  });

  it("spec ids are always valid", () => {
    for (const id of ["9lives", "A.B.C", "x".repeat(80), "build-2026-10-06-abc12"]) expect(specIdFor(id)).toMatch(/^[a-z][a-z0-9_-]{0,63}$/);
  });
});
