// @vitest-environment jsdom
/** The armory lists the models Memex's engines actually serve, and equipping one pins the agent to it. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LoadoutView } from "./LoadoutView";
import { loadCatalog } from "../../lib/catalog";
import { availabilityOf, UNKNOWN_ENV } from "../../lib/acquired";
import { createBuild, loadoutFromBuild, type AgentBuild } from "../../lib/deck";
import { sheetFromLoadout } from "../../lib/loadoutapply";
import { planApply } from "../../lib/buildsheet";
import { localModelId, parseLocalModelId, withLocalModels } from "../../lib/local-models";

const catalog = loadCatalog().catalog!;
const QWEN = { engine: "ollama-docker", model: "qwen3:14b" };
const QWEN_ID = localModelId(QWEN);

function stubBridge(models: string[]) {
  window.memex = {
    isDesktop: true,
    routing: { get: async () => ({ routing: { runStyle: "single", engines: {}, routing: {} }, errors: [] }), set: async () => ({ ok: true }), validate: async () => [], runMap: async () => ({}) },
    engines: {
      list: async () => [{ id: "ollama-docker", kind: "ollama", baseUrl: "http://127.0.0.1:60247" }],
      models: async () => models.map(model => ({ engineId: "ollama-docker", engineKind: "ollama", engineLabel: "Ollama", model })),
    },
    fs: { readDir: async () => { throw new Error("no skills folder"); }, mkdir: async () => {}, writeFile: async () => {} },
    path: async () => "C:/home/tester",
  } as unknown as typeof window.memex;
}

afterEach(() => { cleanup(); delete window.memex; });

describe("local model ids", () => {
  it("round-trips engine and model, model tags and slashes included", () => {
    expect(parseLocalModelId(QWEN_ID)).toEqual(QWEN);
    expect(parseLocalModelId("local:openrouter/meta-llama/llama-3:8b")).toEqual({ engine: "openrouter", model: "meta-llama/llama-3:8b" });
    expect(parseLocalModelId("deepseek-ai/DeepSeek-V3")).toBeNull();
    expect(parseLocalModelId("local:noslash")).toBeNull();
  });

  it("puts served models first in both model planes and keeps a saved one the engines can't see", () => {
    const c = withLocalModels(catalog, [QWEN], ["local:gone/old:7b"]);
    for (const plane of ["weapon", "belt"]) {
      expect(c.items[plane]![0]!.id).toBe(QWEN_ID);
      expect(c.items[plane]!.map(i => i.id)).toContain("local:gone/old:7b");
      expect(c.items[plane]!.length).toBe(catalog.items[plane]!.length + 2);
    }
    expect(c.items.chest).toBe(catalog.items.chest);
    expect(withLocalModels(catalog, null)).toBe(catalog);
  });

  it("is ready while served, missing once it isn't, unknown when engines can't be read", () => {
    const c = withLocalModels(catalog, [QWEN], ["local:gone/old:7b"]);
    const env = { engineModels: [QWEN], skillSlugs: null };
    expect(availabilityOf(c, "weapon", QWEN_ID, env)).toBe("ready");
    expect(availabilityOf(c, "belt", QWEN_ID, env)).toBe("ready");
    expect(availabilityOf(c, "weapon", "local:gone/old:7b", env)).toBe("missing");
    expect(availabilityOf(c, "weapon", QWEN_ID, UNKNOWN_ENV)).toBe("unknown");
  });

  it("Apply routes a served model exactly, without guessing from the repo name", () => {
    const c = withLocalModels(catalog, [QWEN]);
    const state = loadoutFromBuild(c, { ...createBuild(catalog, "A", 0), gear: { weapon: QWEN_ID, belt: [] } } as AgentBuild).state;
    const plan = planApply(sheetFromLoadout(c, state), { runStyle: "single", engines: {}, routing: {} }, [QWEN]);
    expect(plan.changes.map(ch => [ch.slot, ch.to])).toEqual([["default", QWEN]]);
    expect(plan.unmatched).toEqual([]);
  });
});

describe("the armory", () => {
  it("lists the engine's models first and pins the agent when one is equipped", async () => {
    stubBridge(["qwen3:14b"]);
    let saved: AgentBuild | null = null;
    render(<LoadoutView build={createBuild(catalog, "Coder", 0)} onBuildChange={b => { saved = b; }} />);
    const tile = await screen.findByTestId(`browse-${QWEN_ID}`);
    expect(tile.textContent).toContain("qwen3:14b");
    await waitFor(() => expect(screen.getByTestId(`avail-${QWEN_ID}`).getAttribute("data-state")).toBe("ready"));
    fireEvent.click(screen.getByTestId(`pick-${QWEN_ID}`));
    await waitFor(() => expect(saved?.model).toEqual(QWEN));
    expect(saved!.gear.weapon).toBe(QWEN_ID);
  });

  it("opening a build keeps its model even before the engines answer", () => {
    const build = { ...createBuild(catalog, "Coder", 0), gear: { weapon: QWEN_ID, belt: [] }, model: QWEN } as AgentBuild;
    render(<LoadoutView build={build} />);
    expect(screen.queryByText(/no longer in the catalog/)).toBeNull();
  });
});
