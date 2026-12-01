// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GpuLanesSection } from "./GpuLanesSection";

vi.mock("../layout/ModelPickerPopover", () => ({
  readGatewayModels: vi.fn(async () => [{ id: "qwen4-max", label: "qwen4-max", owned_by: "custom", gateway: "custom" }]),
}));

const GPU_A = "GPU-0236956d-3c81-9ccd-d1f5-c12e0745366e";
const GPU_B = "GPU-b23f2137-ee9f-b8db-84fa-cdb6425d473e";
const baseRouting = {
  runStyle: "multi" as const,
  engines: {
    local: { kind: "ollama" as const, label: "Local Ollama", baseUrl: "http://[::1]:11434" },
    gpuA: { kind: "ollama" as const, label: "RTX 5060 Ti · GPU lane", baseUrl: "http://127.0.0.1:49153", runtimeBaseUrl: "http://host.docker.internal:49153", gpuUuid: GPU_A, managedGpuLane: true },
    gpuB: { kind: "ollama" as const, label: "RTX 5060 Ti · GPU lane", baseUrl: "http://127.0.0.1:49154", runtimeBaseUrl: "http://host.docker.internal:49154", gpuUuid: GPU_B, managedGpuLane: true },
  },
  routing: {},
};
let bridge: Record<string, any>;

beforeEach(() => {
  bridge = {
    gpuLanes: {
      list: vi.fn().mockResolvedValue([
        { gpuUuid: GPU_A, gpuName: "RTX 5060 Ti A", vramGb: 16, memoryUsedGb: 8, utilizationPercent: 14, engineId: "gpuA", containerName: "lane-a", state: "running", baseUrl: "http://127.0.0.1:49153", enforcedGpuUuid: GPU_A },
        { gpuUuid: GPU_B, gpuName: "RTX 5060 Ti B", vramGb: 16, engineId: "gpuB", containerName: "lane-b", state: "available" },
      ]),
      start: vi.fn().mockResolvedValue({ ok: true, lane: { gpuUuid: GPU_B, gpuName: "RTX 5060 Ti B", vramGb: 16, engineId: "gpuB", containerName: "lane-b", state: "running", baseUrl: "http://127.0.0.1:49154", runtimeBaseUrl: "http://host.docker.internal:49154" } }),
      stop: vi.fn().mockResolvedValue({ ok: true }),
    },
    routing: {
      get: vi.fn().mockResolvedValue({ routing: baseRouting, errors: [] }),
      set: vi.fn(async (next) => ({ ok: true, routing: next, issues: [] })),
    },
    engines: {
      list: vi.fn().mockResolvedValue([
        { id: "local", kind: "ollama", label: "Local Ollama", baseUrl: "http://[::1]:11434" },
        { id: "gpuA", kind: "ollama", label: "RTX 5060 Ti · GPU lane", baseUrl: "http://127.0.0.1:49153", managedGpuLane: true, gpuUuid: GPU_A },
        { id: "gpuB", kind: "ollama", label: "RTX 5060 Ti · GPU lane", baseUrl: "http://127.0.0.1:49154", managedGpuLane: true, gpuUuid: GPU_B },
      ]),
      models: vi.fn(async (id) => id.startsWith("gpu") ? [{ engineId: id, engineKind: "ollama", engineLabel: "RTX lane", model: "qwen3:14b" }] : [{ engineId: id, engineKind: "ollama", engineLabel: "Local", model: "qwen3:8b" }]),
      pull: vi.fn().mockResolvedValue({ ok: true }),
    },
  };
  window.memex = bridge as never;
});

afterEach(() => { cleanup(); delete (window as unknown as { memex?: unknown }).memex; });

describe("GPU lane settings", () => {
  it("starts the selected UUID with a runtime host and reports the registered lane", async () => {
    render(<GpuLanesSection />);
    await screen.findByText(GPU_A);
    fireEvent.change(screen.getByLabelText("GPU lane runtime host"), { target: { value: "http://127.0.0.1" } });
    fireEvent.click(screen.getByRole("button", { name: "Start pinned lane" }));
    expect((await screen.findByRole("status")).textContent).toContain("registered as gpuB");
    expect(bridge.gpuLanes.start).toHaveBeenCalledWith(GPU_B, "http://127.0.0.1");
  });

  it("shows image download progress from the lane status while a start is in flight", async () => {
    let resolveStart: (value: unknown) => void = () => undefined;
    bridge.gpuLanes.start = vi.fn(() => new Promise((resolve) => { resolveStart = resolve; }));
    render(<GpuLanesSection />);
    await screen.findByText(GPU_A);
    const inventory = await bridge.gpuLanes.list();
    bridge.gpuLanes.list = vi.fn().mockResolvedValue(inventory.map((lane: { gpuUuid: string }) => lane.gpuUuid === GPU_B
      ? { ...lane, progress: { phase: "pulling", text: "Downloading Ollama image… layer 2 / 7", layersDone: 2, layersTotal: 7 } }
      : lane));
    fireEvent.click(screen.getByRole("button", { name: "Start pinned lane" }));
    await waitFor(() => expect(screen.getByLabelText("Progress for RTX 5060 Ti B").textContent).toBe("Downloading Ollama image… layer 2 / 7"), { timeout: 4000 });
    resolveStart({ ok: true, lane: { gpuName: "RTX 5060 Ti B", engineId: "gpuB" } });
  });

  it("routes an explicit role to the selected lane and model", async () => {
    render(<GpuLanesSection />);
    const engine = await screen.findByLabelText("researcher engine");
    const laneOptions = Array.from(engine.querySelectorAll("option")).filter((option) => option.value.startsWith("gpu"));
    expect(laneOptions.map((option) => option.textContent)).toEqual([
      `RTX 5060 Ti · GPU lane — ${GPU_A}`,
      `RTX 5060 Ti · GPU lane — ${GPU_B}`,
    ]);
    fireEvent.change(engine, { target: { value: "gpuA" } });
    await screen.findByRole("option", { name: "qwen3:14b" });
    fireEvent.change(screen.getByLabelText("researcher model"), { target: { value: "qwen3:14b" } });
    expect((await screen.findByRole("status")).textContent).toContain("researcher now uses qwen3:14b on gpuA");
    expect(bridge.routing.set).toHaveBeenCalledWith(expect.objectContaining({
      routing: { researcher: { engine: "gpuA", model: "qwen3:14b" } },
    }));
    fireEvent.change(engine, { target: { value: "gpuB" } });
    expect(bridge.routing.set).toHaveBeenLastCalledWith(expect.objectContaining({
      routing: { researcher: { engine: "gpuB", model: "qwen3:14b" } },
    }));
  });

  it("does not offer role overrides while one pinned-model mode is active", async () => {
    bridge.routing.get.mockResolvedValue({ routing: { ...baseRouting, runStyle: "single" }, errors: [] });
    render(<GpuLanesSection />);
    expect(await screen.findByText(/one-pinned-model mode/)).toBeTruthy();
    expect(screen.queryByLabelText("researcher engine")).toBeNull();
  });

  it("keeps an empty GPU selectable and assigns a model from the shared library", async () => {
    bridge.engines.models.mockImplementation(async (id: string) => id === "gpuA"
      ? [{ engineId: id, engineKind: "ollama", engineLabel: "GPU A", model: "shared-model:latest" }]
      : []);
    render(<GpuLanesSection />);
    const engine = await screen.findByLabelText("researcher engine");
    await waitFor(() => expect(bridge.engines.models).toHaveBeenCalledWith("gpuB"));
    fireEvent.change(engine, { target: { value: "gpuB" } });
    expect((engine as HTMLSelectElement).value).toBe("gpuB");
    await screen.findByText(/Assignments can be saved now/);
    fireEvent.change(screen.getByLabelText("researcher model"), { target: { value: "shared-model:latest" } });
    await waitFor(() => expect(bridge.routing.set).toHaveBeenCalledWith(expect.objectContaining({
      routing: { researcher: { engine: "gpuB", model: "shared-model:latest" } },
    })));
    expect(bridge.engines.pull).not.toHaveBeenCalled();
  });

  it("assigns a role to an API-provider model", async () => {
    render(<GpuLanesSection />);
    const engine = await screen.findByLabelText("Coordinator engine");
    await screen.findAllByRole("option", { name: "API provider" });
    fireEvent.change(engine, { target: { value: "api" } });
    expect((await screen.findByRole("status")).textContent).toContain("collective.coordinator now uses qwen4-max through its API provider");
    expect(bridge.routing.set).toHaveBeenCalledWith(expect.objectContaining({
      routing: { "collective.coordinator": { engine: "api", model: "qwen4-max" } },
    }));
  });
});
