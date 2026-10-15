// @vitest-environment jsdom
/** The builder shows which models and skills are already on this machine, and says nothing it cannot know. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LoadoutView } from "./LoadoutView";
import { loadCatalog } from "../../lib/catalog";
import { equip } from "../../lib/loadout";
import { buildFromLoadout, createBuild, loadoutFromBuild } from "../../lib/deck";

const catalog = loadCatalog().catalog!;
const [first, second] = catalog.items.weapon!;

function stubBridge(models: string[]) {
  window.memex = {
    isDesktop: true,
    routing: { get: async () => ({ routing: { runStyle: "single", engines: {}, routing: {} }, errors: [] }), set: async () => ({ ok: true }), validate: async () => [], runMap: async () => ({}) },
    engines: {
      list: async () => [{ id: "ollama", kind: "ollama", baseUrl: "http://127.0.0.1:11434" }],
      models: async () => models.map(model => ({ engineId: "ollama", engineKind: "ollama", engineLabel: "ollama", model })),
    },
    fs: { readDir: async () => { throw new Error("no skills folder"); }, mkdir: async () => {}, writeFile: async () => {} },
    path: async () => "C:/home/tester",
  } as unknown as typeof window.memex;
}

afterEach(() => { cleanup(); delete window.memex; });

describe("acquired state in the builder", () => {
  it("without the native bridge it claims nothing either way", () => {
    render(<LoadoutView />);
    expect(screen.queryByTestId(`avail-${first!.id}`)).toBeNull();
    expect(screen.queryByTestId("hide-missing")).toBeNull();
  });

  it("marks what an engine serves as ready and the rest as not acquired", async () => {
    stubBridge([`${first!.id}:latest`]);
    render(<LoadoutView />);
    await waitFor(() => expect(screen.getByTestId(`avail-${first!.id}`).getAttribute("data-state")).toBe("ready"));
    expect(screen.getByTestId(`avail-${second!.id}`).getAttribute("data-state")).toBe("not-acquired");
    expect(screen.getByTestId(`browse-${second!.id}`).className).toContain("border-dashed");
    expect(screen.getByTestId(`browse-${first!.id}`).className).not.toContain("border-dashed");
  });

  it("can hide what is not on this machine, and shows the cost of the build", async () => {
    stubBridge([`${first!.id}:latest`]);
    render(<LoadoutView />);
    await screen.findByTestId("hide-missing");
    fireEvent.click(screen.getByTestId("hide-missing"));
    expect(screen.queryByTestId(`browse-${second!.id}`)).toBeNull();
    expect(screen.getByTestId(`browse-${first!.id}`)).toBeTruthy();

    fireEvent.click(screen.getByTestId(`pick-${first!.id}`));
    await waitFor(() => expect(screen.getByTestId("acquired-summary").textContent).toContain("1 ready"));
  });

  it("an equipped item that is not on this machine is marked on its socket", async () => {
    stubBridge([`${first!.id}:latest`]);
    render(<LoadoutView />);
    await screen.findByTestId(`avail-${second!.id}`);
    fireEvent.click(screen.getByTestId(`pick-${second!.id}`));
    await waitFor(() => expect(screen.getByTestId("avail-weapon").textContent).toContain("not acquired"));
    expect(screen.getByTestId("acquired-summary").textContent).toContain("1 to acquire");
  });
});

describe("missing items in the builder", () => {
  it("an equipped item the build acquired earlier, now gone, is marked missing and counted", async () => {
    stubBridge([`${second!.id}:latest`]); // something else is served; the recorded model is not
    const base = createBuild(catalog, "A", 1, "build-a");
    const build = {
      ...buildFromLoadout(catalog, base, equip(loadoutFromBuild(catalog, base).state, "weapon", first!.id)),
      acquired: { [first!.id]: { kind: "model" as const, engine: "ollama", model: "gone:1b", at: "t" } },
    };
    render(<LoadoutView build={build} onBuildChange={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("avail-weapon").textContent).toContain("missing"));
    expect(screen.getByTestId("acquired-summary").textContent).toContain("1 missing");
    expect(screen.getByTestId("needs-attention").textContent).toContain("was ollama/gone:1b");
  });

  it("an acquisition made in the Apply card is written back into the build", async () => {
    const bridge = stubBridge([]);
    void bridge;
    window.memex!.skillRepo = {
      list: async (repo: string) => ({ ok: true, repo, sha: "d".repeat(40), truncated: false, skills: [{ dir: "", name: "s", fileCount: 1 }] }),
      fetch: async (repo: string, sha: string, dir: string) => ({ ok: true, repo, sha, dir, files: [{ path: "SKILL.md", content: "x" }], skipped: [] }),
      install: async (p: { files: Array<{ path: string }> }) => ({ ok: true, written: p.files.map(f => f.path), replaced: false }),
    } as never;
    const skillSlot = catalog.slots.find(s => s.cat === "skills")!.id;
    const skillItem = catalog.items[skillSlot]![0]!;
    const base = createBuild(catalog, "A", 1, "build-a");
    const build = buildFromLoadout(catalog, base, equip(loadoutFromBuild(catalog, base).state, skillSlot, skillItem.id));
    const changes: Array<Record<string, unknown>> = [];
    render(<LoadoutView build={build} onBuildChange={b => changes.push(b)} />);
    fireEvent.click(await screen.findByTestId("apply-skills"));
    await waitFor(() => expect(changes.some(c => c.acquired)).toBe(true));
    const last = changes.filter(c => c.acquired).at(-1)!;
    expect((last.acquired as Record<string, { kind: string; repo: string }>)[skillItem.id]).toMatchObject({ kind: "skill", repo: skillItem.id });
  });
});
