import { describe, expect, it, vi } from "vitest";
import { EngineMonitor, PROFILE_ENGINE_ID, type EngineMonitorDeps } from "../engine-monitor";
import type { RoutingConfig } from "../routing-config";
import type { EngineDiscovery } from "../engine-discovery";
import type { GpuLane } from "../gpu-lanes";

const GPU = "GPU-11111111-2222-3333-4444-555555555555";
const lane = (port: number, state: GpuLane["state"] = "running"): GpuLane => ({
  gpuUuid: GPU, gpuName: "RTX 5060 Ti", vramGb: 16, engineId: "ollama-gpu0", containerName: "c", state,
  baseUrl: `http://127.0.0.1:${port}`, enforcedGpuUuid: GPU,
});
const down: EngineDiscovery = { kind: "ollama", installed: "unknown", running: false, baseUrl: null, evidence: "", models: [] };
const up = (baseUrl: string, kind: EngineDiscovery["kind"] = "ollama"): EngineDiscovery => ({ kind, installed: "yes", running: true, baseUrl, evidence: "", models: [] });

function setup(opts: {
  routing: RoutingConfig; alive: string[]; lanes?: GpuLane[]; discovered?: EngineDiscovery[]; profile?: string; local?: string[];
}) {
  let routing = opts.routing;
  const alive = new Set(opts.alive);
  const probed: string[] = [];
  const saves: RoutingConfig[] = [];
  const events: Array<{ routingChanged: boolean }> = [];
  const state = { lanes: opts.lanes ?? [], discovered: opts.discovered ?? [down], clock: 0 };
  const deps: EngineMonitorDeps = {
    getRouting: () => routing,
    saveRouting: (next) => { saves.push(next); routing = next; return { ok: true }; },
    profileOllamaUrl: () => opts.profile ?? "http://localhost:11434",
    localAddresses: async () => opts.local ?? ["192.168.1.20"],
    listLanes: async () => state.lanes,
    discover: async () => state.discovered,
    fetchFn: (async (url: string) => {
      probed.push(url);
      return { ok: alive.has(new URL(url).origin) } as Response;
    }) as never,
    onChange: (_s, routingChanged) => events.push({ routingChanged }),
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, state.clock++)),
  };
  return { monitor: new EngineMonitor(deps), alive, probed, saves, events, state, routing: () => routing };
}

const base = (engines: RoutingConfig["engines"], r: RoutingConfig["routing"] = {}): RoutingConfig => ({ runStyle: "multi", engines, routing: r });

describe("EngineMonitor", () => {
  it("marks each engine reachable or not, with lastSeen kept across a later outage", async () => {
    const t = setup({
      routing: base({ a: { kind: "ollama", baseUrl: "http://127.0.0.1:11500" }, b: { kind: "llama.cpp", baseUrl: "http://127.0.0.1:8080" } }),
      alive: ["http://127.0.0.1:11500"],
    });
    const first = await t.monitor.refresh();
    const a1 = first.engines.find((e) => e.id === "a")!;
    expect(a1).toMatchObject({ reachable: true, source: "configured" });
    expect(a1.lastSeen).toBeTruthy();
    expect(first.engines.find((e) => e.id === "b")).toMatchObject({ reachable: false });
    expect(first.engines.find((e) => e.id === "b")!.lastSeen).toBeUndefined();
    t.alive.clear();
    const second = await t.monitor.refresh();
    const a2 = second.engines.find((e) => e.id === "a")!;
    expect(a2.reachable).toBe(false);
    expect(a2.lastSeen).toBe(a1.lastSeen);
  });

  it("probes /api/tags for Ollama and /health for llama.cpp, nothing that loads a model", async () => {
    const t = setup({ routing: base({ a: { kind: "ollama", baseUrl: "http://127.0.0.1:11500" }, b: { kind: "llama.cpp", baseUrl: "http://127.0.0.1:8080" } }), alive: [] });
    await t.monitor.refresh();
    expect(t.probed).toContain("http://127.0.0.1:11500/api/tags");
    expect(t.probed).toContain("http://127.0.0.1:8080/health");
    expect(t.probed.some((u) => /generate|chat|embed|pull/.test(u))).toBe(false);
  });

  it("follows a managed lane to its new published port and saves it (user entries untouched)", async () => {
    const t = setup({
      routing: base({
        mine: { kind: "ollama", baseUrl: "http://127.0.0.1:11500", label: "Mine" },
        "ollama-gpu0": { kind: "ollama", baseUrl: "http://127.0.0.1:32768", runtimeBaseUrl: "http://host.docker.internal:32768", gpuUuid: GPU, managedGpuLane: true, label: "lane" },
      }),
      alive: ["http://127.0.0.1:32768", "http://127.0.0.1:11500"], lanes: [lane(32768)],
    });
    await t.monitor.refresh();
    expect(t.saves).toHaveLength(0);
    t.state.lanes = [lane(40001)];
    t.alive.clear(); t.alive.add("http://127.0.0.1:40001");
    const snap = await t.monitor.refresh();
    expect(t.saves).toHaveLength(1);
    const saved = t.routing().engines;
    expect(saved["ollama-gpu0"]).toMatchObject({ baseUrl: "http://127.0.0.1:40001", runtimeBaseUrl: "http://host.docker.internal:40001" });
    expect(saved.mine).toEqual({ kind: "ollama", baseUrl: "http://127.0.0.1:11500", label: "Mine" });
    expect(snap.engines.find((e) => e.id === "ollama-gpu0")).toMatchObject({ reachable: true, source: "lane", managedGpuLane: true, baseUrl: "http://127.0.0.1:40001" });
    expect(t.events.at(-1)?.routingChanged).toBe(true);
  });

  it("shows a running lane that was never saved, without saving it", async () => {
    const t = setup({ routing: base({}), alive: ["http://127.0.0.1:32768"], lanes: [lane(32768)] });
    const snap = await t.monitor.refresh();
    expect(snap.engines.find((e) => e.id === "ollama-gpu0")).toMatchObject({ reachable: true, source: "lane" });
    expect(t.saves).toHaveLength(0);
  });

  it("adds a newly discovered LOCAL engine once, and never one already saved at another spelling", async () => {
    const t = setup({
      routing: base({ ollama: { kind: "ollama", baseUrl: "http://localhost:11434" } }),
      alive: ["http://[::1]:11434", "http://127.0.0.1:11500"],
      discovered: [up("http://[::1]:11434")],
    });
    await t.monitor.refresh();
    expect(t.saves).toHaveLength(0); // localhost:11434 is [::1]:11434
    t.state.discovered = [up("http://127.0.0.1:11500")];
    const snap = await t.monitor.refresh();
    expect(t.saves).toHaveLength(1);
    expect(Object.keys(t.routing().engines).sort()).toEqual(["ollama", "ollama-11500"]);
    expect(snap.engines.find((e) => e.id === "ollama-11500")).toMatchObject({ source: "discovered", reachable: true });
    await t.monitor.refresh();
    expect(t.saves).toHaveLength(1); // idempotent
  });

  it("never adopts or probes another machine's Ollama; an allowRemote engine is allowed", async () => {
    const t = setup({
      routing: base({
        lan: { kind: "ollama", baseUrl: "http://192.168.9.9:11434" },
        lab: { kind: "ollama", baseUrl: "http://192.168.9.10:11434", allowRemote: true },
      }),
      alive: ["http://192.168.9.9:11434", "http://192.168.9.10:11434", "http://192.168.9.11:11434"],
      discovered: [up("http://192.168.9.11:11434")],
    });
    const snap = await t.monitor.refresh();
    expect(t.saves).toHaveLength(0);
    expect(snap.engines.find((e) => e.id === "lan")).toMatchObject({ allowed: false, reachable: false });
    expect(snap.engines.find((e) => e.id === "lab")).toMatchObject({ allowed: true, reachable: true });
    expect(t.probed.some((u) => u.includes("192.168.9.9") || u.includes("192.168.9.11"))).toBe(false);
  });

  it("this machine's own LAN address counts as local", async () => {
    const t = setup({ routing: base({ me: { kind: "ollama", baseUrl: "http://192.168.1.20:11434" } }), alive: ["http://192.168.1.20:11434"], local: ["192.168.1.20"] });
    const snap = await t.monitor.refresh();
    expect(snap.engines.find((e) => e.id === "me")).toMatchObject({ allowed: true, reachable: true });
  });

  it("lists the profile's Ollama URL as one engine among the others, never saved, deduped by address", async () => {
    const t = setup({ routing: base({ lane: { kind: "ollama", baseUrl: "http://127.0.0.1:32768" } }), alive: ["http://127.0.0.1:32768"], profile: "http://localhost:11434" });
    const snap = await t.monitor.refresh();
    expect(snap.engines.find((e) => e.id === PROFILE_ENGINE_ID)).toMatchObject({ source: "profile", reachable: false });
    expect(t.saves).toHaveLength(0);
    const same = setup({ routing: base({ o: { kind: "ollama", baseUrl: "http://127.0.0.1:11434" } }), alive: [], profile: "http://localhost:11434" });
    expect((await same.monitor.refresh()).engines.some((e) => e.id === PROFILE_ENGINE_ID)).toBe(false);
  });

  it("start() refreshes immediately and on the interval", async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ routing: base({ a: { kind: "ollama", baseUrl: "http://127.0.0.1:11500" } }), alive: ["http://127.0.0.1:11500"] });
      t.monitor.start(60_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(t.monitor.snapshot()?.engines.find((e) => e.id === "a")?.reachable).toBe(true);
      const n = t.probed.length;
      t.alive.clear();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(t.probed.length).toBeGreaterThan(n);
      expect(t.monitor.snapshot()?.engines.find((e) => e.id === "a")?.reachable).toBe(false);
      t.monitor.stop();
    } finally { vi.useRealTimers(); }
  });
});
