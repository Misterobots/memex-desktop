// @vitest-environment jsdom
/** A model picked from a discovered Ollama (Docker, a GPU lane) travels to the runtime as role routes. */
import { afterEach, describe, expect, it } from "vitest";
import { runtimeEngineHosts, selectedModelRoutes, type EngineStatus } from "../engine-status";
import { ROUTING_ROWS, type RoutingConfig } from "../routing-config";
import { withSelectedModelRoutes } from "../../src/lib/model-routes";

const GEMMA = "mannix/gemma4-26b-agentic:latest";
const DOCKER = { id: "ollama-docker", kind: "ollama", baseUrl: "http://127.0.0.1:60247/" };
const roles = ROUTING_ROWS.filter((r) => r.role && r.perRoleBindable).map((r) => r.role!);
const routing = { runStyle: "multi", engines: { ollama: { kind: "ollama", baseUrl: "http://[::1]:11434" } }, routing: {} } as unknown as RoutingConfig;

describe("selectedModelRoutes", () => {
  it("routes every bindable role to a discovered engine, reachable as-is from a native runtime", () => {
    const routes = selectedModelRoutes(routing, DOCKER, GEMMA, true);
    expect(Object.keys(routes).sort()).toEqual([...roles].sort());
    expect(routes[roles[0]!]).toEqual({ engine_id: "ollama-docker", engine_kind: "ollama", base_url: "http://127.0.0.1:60247",
      runtime_base_url: "http://127.0.0.1:60247", model: GEMMA });
  });

  it("invents no runtime address for a container runtime, and uses a saved engine's own", () => {
    expect(selectedModelRoutes(routing, DOCKER, GEMMA, false)[roles[0]!]!.runtime_base_url).toBeUndefined();
    const saved = { ...routing, engines: { lane: { kind: "ollama", baseUrl: "http://127.0.0.1:61000", runtimeBaseUrl: "http://host.docker.internal:61000" } } } as unknown as RoutingConfig;
    expect(selectedModelRoutes(saved, { id: "lane", kind: "ollama", baseUrl: "http://127.0.0.1:61000" }, GEMMA, true)[roles[0]!]!.runtime_base_url)
      .toBe("http://host.docker.internal:61000");
  });

  it("routes nothing for a non-Ollama engine or no model", () => {
    expect(selectedModelRoutes(routing, { ...DOCKER, kind: "llama.cpp" }, GEMMA, true)).toEqual({});
    expect(selectedModelRoutes(routing, DOCKER, "  ", true)).toEqual({});
  });
});

describe("withSelectedModelRoutes", () => {
  afterEach(() => { delete (window as unknown as { memex?: unknown }).memex; });

  it("fills only the roles nobody assigned", async () => {
    const all = selectedModelRoutes(routing, DOCKER, GEMMA, true);
    (window as unknown as { memex: unknown }).memex = { isDesktop: true, routing: { modelRoutes: async () => all } };
    const own = { engine_id: "lane", engine_kind: "ollama", base_url: "http://127.0.0.1:61000", model: "qwen3:14b" };
    const merged = await withSelectedModelRoutes(GEMMA, { [roles[1]!]: "qwen4-max" }, { [roles[0]!]: own });
    expect(merged[roles[0]!]).toBe(own);
    expect(merged[roles[1]!]).toBeUndefined();
    for (const role of roles.slice(2)) expect(merged[role]!.model).toBe(GEMMA);
  });

  it("changes nothing without a bridge or when no engine serves the model", async () => {
    expect(await withSelectedModelRoutes(GEMMA, {}, {})).toEqual({});
    (window as unknown as { memex: unknown }).memex = { isDesktop: true, routing: { modelRoutes: async () => ({}) } };
    expect(await withSelectedModelRoutes(GEMMA, {}, {})).toEqual({});
  });
});

describe("runtimeEngineHosts", () => {
  const status = (over: Partial<EngineStatus>): EngineStatus => ({ id: "x", label: "x", kind: "ollama", baseUrl: "http://127.0.0.1:61000",
    source: "configured", allowed: true, reachable: true, checkedAt: "", ...over });

  it("sends every allowed, answering Ollama, lanes as their own tier, at the runtime's address", () => {
    const saved = { ...routing, engines: { box: { kind: "ollama", baseUrl: "http://127.0.0.1:62000", runtimeBaseUrl: "http://host.docker.internal:62000" } } } as unknown as RoutingConfig;
    expect(runtimeEngineHosts([
      status({ id: "ollama", baseUrl: "http://[::1]:11434", reachable: false }),
      status({ id: "found", source: "discovered", baseUrl: "http://127.0.0.1:61000/" }),
      status({ id: "box", baseUrl: "http://127.0.0.1:62000" }),
      status({ id: "lane-1", source: "lane", managedGpuLane: true, baseUrl: "http://127.0.0.1:60247" }),
      status({ id: "turing", baseUrl: "http://192.168.2.103:11434", allowed: false, reachable: false }),
      status({ id: "cpp", kind: "llama.cpp" as EngineStatus["kind"], baseUrl: "http://127.0.0.1:8080" }),
    ], saved)).toEqual({
      hosts: ["http://127.0.0.1:61000", "http://host.docker.internal:62000"],
      laneHosts: ["http://127.0.0.1:60247"],
    });
  });
});
