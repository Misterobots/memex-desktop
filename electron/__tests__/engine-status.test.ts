import { describe, expect, it } from "vitest";
import { planRoleRouting, routeProblems, summariseOllama, type EngineStatus } from "../engine-status";
import type { RoutingConfig } from "../routing-config";

const NOW = "2026-01-01T00:00:00.000Z";
const st = (over: Partial<EngineStatus> & { id: string }): EngineStatus => ({
  label: over.id, kind: "ollama", baseUrl: "http://127.0.0.1:11434", source: "configured",
  allowed: true, reachable: true, checkedAt: NOW, ...over,
});

describe("summariseOllama (Local models health)", () => {
  it("is reachable through a non-default engine, and names it", () => {
    const s = summariseOllama([
      st({ id: "profile-ollama", label: "Ollama (profile address)", source: "profile", reachable: false }),
      st({ id: "ollama-gpu0", label: "RTX 5060 Ti · GPU lane", source: "lane", managedGpuLane: true, baseUrl: "http://127.0.0.1:32768" }),
    ]);
    expect(s.state).toBe("connected");
    expect(s.via).toBe("RTX 5060 Ti · GPU lane");
    expect(s.suggestStartOllama).toBe(false);
    expect(s.fix).toBe("");
  });

  it("suggests starting Ollama only when no Ollama engine exists", () => {
    expect(summariseOllama([])).toMatchObject({ state: "disconnected", suggestStartOllama: true });
    expect(summariseOllama([]).fix).toMatch(/Start Ollama/);
    // only the implicit profile address, and it is down: still "start Ollama"
    const implicit = summariseOllama([st({ id: "profile-ollama", source: "profile", reachable: false })]);
    expect(implicit.suggestStartOllama).toBe(true);
  });

  it("does not say 'start Ollama' when a configured GPU lane is the one that is down", () => {
    const s = summariseOllama([
      st({ id: "profile-ollama", source: "profile", reachable: false }),
      st({ id: "ollama-gpu0", label: "RTX 5060 Ti · GPU lane", source: "lane", managedGpuLane: true, reachable: false }),
    ]);
    expect(s.state).toBe("disconnected");
    expect(s.suggestStartOllama).toBe(false);
    expect(s.fix).toContain("RTX 5060 Ti · GPU lane");
    expect(s.fix).toContain("Settings → GPU lanes");
    expect(s.fix).not.toMatch(/Start Ollama/);
  });

  it("points at a configured non-lane engine's address when it is down", () => {
    const s = summariseOllama([st({ id: "ollama-alt", label: "Alt", baseUrl: "http://127.0.0.1:11500", reachable: false })]);
    expect(s.fix).toContain("Alt");
    expect(s.fix).toContain("http://127.0.0.1:11500");
    expect(s.suggestStartOllama).toBe(false);
  });

  it("ignores engines the host policy disallows and llama.cpp engines", () => {
    const s = summariseOllama([
      st({ id: "lan", baseUrl: "http://192.168.9.9:11434", allowed: false, reachable: false }),
      st({ id: "llama", kind: "llama.cpp", baseUrl: "http://127.0.0.1:8080", reachable: true }),
    ]);
    expect(s.state).toBe("disconnected");
    expect(s.suggestStartOllama).toBe(true);
  });
});

const table = (over: Partial<RoutingConfig> = {}): RoutingConfig => ({
  runStyle: "multi",
  engines: {
    ollama: { kind: "ollama", baseUrl: "http://localhost:11434" },
    lane: { kind: "ollama", baseUrl: "http://127.0.0.1:32768", runtimeBaseUrl: "http://host.docker.internal:32768" },
  },
  routing: {
    default: { engine: "lane", model: "qwen3:14b" },
    architect: { engine: "ollama", model: "qwen3.8:27b" },
  },
  ...over,
});

describe("planRoleRouting (run-time fallback)", () => {
  it("keeps a healthy route as it is, with no notice", () => {
    const plan = planRoleRouting(table(), [st({ id: "ollama" }), st({ id: "lane" })], ["127.0.0.1"]);
    expect(plan.roleRoutes.architect?.engine_id).toBe("ollama");
    expect(plan.roleModels.architect).toBe("qwen3.8:27b");
    expect(plan.notices).toEqual([]);
  });

  it("uses routing.default and says so when the routed engine is unreachable", () => {
    const plan = planRoleRouting(table(), [st({ id: "ollama", reachable: false }), st({ id: "lane" })], ["127.0.0.1"]);
    expect(plan.roleRoutes.architect).toMatchObject({ engine_id: "lane", model: "qwen3:14b" });
    expect(plan.roleModels.architect).toBe("qwen3:14b");
    expect(plan.notices).toEqual(["architect: engine 'ollama' isn't available — using your default qwen3:14b."]);
  });

  it("uses routing.default when the routed engine no longer exists in the table", () => {
    const t = table({ routing: { default: { engine: "lane", model: "qwen3:14b" }, architect: { engine: "ghost", model: "x:1" } } });
    const plan = planRoleRouting(t, [st({ id: "ollama" }), st({ id: "lane" })], ["127.0.0.1"]);
    expect(plan.roleRoutes.architect?.engine_id).toBe("lane");
    expect(plan.notices[0]).toContain("engine 'ghost' isn't available");
  });

  it("drops the role (runtime defaults) when the default is unreachable too, never a third engine", () => {
    const t = table({ engines: { ...table().engines, spare: { kind: "ollama", baseUrl: "http://127.0.0.1:1" } } });
    const plan = planRoleRouting(t, [st({ id: "ollama", reachable: false }), st({ id: "lane", reachable: false }), st({ id: "spare" })], ["127.0.0.1"]);
    expect(plan.roleRoutes.architect).toBeUndefined();
    expect(plan.roleModels.architect).toBeUndefined();
    expect(plan.notices[0]).toMatch(/default isn't either/);
  });

  it("never falls back to a disallowed host", () => {
    const t = table({ engines: {
      ollama: { kind: "ollama", baseUrl: "http://localhost:11434" },
      lan: { kind: "ollama", baseUrl: "http://192.168.9.9:11434" },
    }, routing: { default: { engine: "lan", model: "qwen3:14b" }, architect: { engine: "ollama", model: "m:1" } } });
    const plan = planRoleRouting(t, [st({ id: "ollama", reachable: false }), st({ id: "lan", baseUrl: "http://192.168.9.9:11434", allowed: false, reachable: false })], ["127.0.0.1"]);
    expect(plan.roleRoutes.architect).toBeUndefined();
    expect(JSON.stringify(plan)).not.toContain("192.168.9.9");
    // with no statuses at all the policy is still applied from the machine's addresses
    const blindLanFirst = planRoleRouting({ ...t, routing: { default: { engine: "ollama", model: "m:1" }, architect: { engine: "lan", model: "x:1" } } }, null, ["127.0.0.1"]);
    expect(blindLanFirst.roleRoutes.architect?.engine_id).toBe("ollama"); // routed at a blocked host -> default
    expect(blindLanFirst.notices).toHaveLength(1);
    const blindLanDefault = planRoleRouting(t, null, ["127.0.0.1"]);
    expect(blindLanDefault.roleRoutes.architect?.engine_id).toBe("ollama"); // healthy route is kept
  });

  it("an allowRemote engine with a status is a legitimate route", () => {
    const t = table({ engines: { lan: { kind: "ollama", baseUrl: "http://192.168.9.9:11434", allowRemote: true } }, routing: { architect: { engine: "lan", model: "m:1" } } });
    const plan = planRoleRouting(t, [st({ id: "lan", baseUrl: "http://192.168.9.9:11434", allowed: true, reachable: true })], ["127.0.0.1"]);
    expect(plan.roleRoutes.architect?.engine_id).toBe("lan");
    expect(plan.notices).toEqual([]);
  });

  it("a default served by an API provider is a valid fallback", () => {
    const t = table({ routing: { default: { engine: "api", model: "gpt-x" }, architect: { engine: "ollama", model: "m:1" } } });
    const plan = planRoleRouting(t, [st({ id: "ollama", reachable: false })], ["127.0.0.1"]);
    expect(plan.roleRoutes.architect).toBeUndefined();
    expect(plan.roleModels.architect).toBe("gpt-x");
    expect(plan.notices).toHaveLength(1);
  });

  it("does not touch single run style", () => {
    const plan = planRoleRouting(table({ runStyle: "single" }), [st({ id: "ollama", reachable: false })], []);
    expect(plan).toEqual({ roleModels: {}, roleRoutes: {}, notices: [] });
  });
});

describe("routeProblems (Settings flags)", () => {
  it("flags a missing engine, an unreachable engine and a blocked engine, and rewrites nothing", () => {
    const t = table({ engines: {
      ollama: { kind: "ollama", baseUrl: "http://localhost:11434" },
      lan: { kind: "ollama", baseUrl: "http://192.168.9.9:11434" },
    }, routing: {
      default: { engine: "ollama", model: "a:1" },
      architect: { engine: "ghost", model: "b:1" },
      devops: { engine: "ollama", model: "c:1" },
      analyst: { engine: "lan", model: "d:1" },
    } });
    const before = JSON.stringify(t);
    const problems = routeProblems(t, [st({ id: "ollama", reachable: false }), st({ id: "lan", allowed: false, reachable: false })]);
    expect(problems.map((p) => [p.slot, p.problem])).toEqual([
      ["default", "unreachable"], ["architect", "missing"], ["devops", "unreachable"], ["analyst", "blocked"],
    ]);
    expect(JSON.stringify(t)).toBe(before);
  });

  it("without statuses it only reports engines that do not exist", () => {
    const t = table({ routing: { architect: { engine: "ghost", model: "b:1" }, devops: { engine: "ollama", model: "c:1" } } });
    expect(routeProblems(t, null).map((p) => p.slot)).toEqual(["architect"]);
  });
});
