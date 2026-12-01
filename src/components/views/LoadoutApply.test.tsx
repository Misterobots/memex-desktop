// @vitest-environment jsdom
/**
 * B4 tests for the APPLY card. The bridge is stubbed the way the settings
 * tests stub theirs (partial window.memex, cast). The invariants asserted
 * here are the L-series disciplines, now reached from the grid: validate
 * BEFORE set, refusal never writes, unmatched routes only through an
 * explicit override pick, skill writes are mkdir+writeFile and a firewall
 * denial is surfaced, leftovers are manual steps.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LoadoutApply } from "./LoadoutApply";
import { loadCatalog } from "../../lib/catalog";
import { emptyLoadout, equip } from "../../lib/loadout";
import type { RoutingConfig, RoutingIssue } from "../../../electron/routing-config";

const { catalog } = loadCatalog();
if (!catalog) throw new Error("catalog must parse for apply tests");

const TABLE: RoutingConfig = {
  runStyle: "single",
  engines: { ollama: { kind: "ollama", baseUrl: "http://127.0.0.1:11434" } },
  routing: {},
};

function stubBridge(impl: {
  engineModels?: string[];
  validate?: (next: unknown) => Promise<RoutingIssue[]>;
  mkdir?: (path: string) => Promise<void>;
} = {}) {
  const set = vi.fn(async (next: RoutingConfig) => ({ ok: true, routing: next, issues: [] }));
  const validate = vi.fn(impl.validate ?? (async (_next: unknown): Promise<RoutingIssue[]> => []));
  const mkdir = vi.fn(impl.mkdir ?? (async (_path: string) => {}));
  const writeFile = vi.fn(async (_path: string, _content: string) => {});
  const models = impl.engineModels ?? [];
  window.memex = {
    isDesktop: true,
    routing: { get: async () => ({ routing: TABLE, errors: [] }), set, validate, runMap: async () => ({}) },
    engines: {
      list: async () => [{ id: "ollama", kind: "ollama", baseUrl: "http://127.0.0.1:11434" }],
      models: async () => models.map(model => ({ engineId: "ollama", engineKind: "ollama" as const, engineLabel: "ollama", model })),
    },
    fs: { mkdir, writeFile },
    path: async () => "C:/home/tester",
  } as unknown as typeof window.memex;
  return { set, validate, mkdir, writeFile };
}

afterEach(() => {
  cleanup();
  delete window.memex;
});

describe("LoadoutApply — routing section", () => {
  it("stages an engine-served model and, on Apply, validates BEFORE it sets", async () => {
    const b = stubBridge({ engineModels: ["deepseek-ai/DeepSeek-V3:latest"] });
    render(<LoadoutApply catalog={catalog} state={equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3")} />);
    const row = await screen.findByTestId("change-default");
    expect(row.textContent).toContain("unset");
    expect(row.textContent).toContain("ollama/deepseek-ai/DeepSeek-V3:latest");

    fireEvent.click(screen.getByTestId("apply-routing"));
    // Routing is global: nothing is validated or written until the change is confirmed.
    expect(screen.getByTestId("routing-confirm").textContent).toContain("every agent and mode");
    expect(b.validate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("routing-confirm-yes"));
    await waitFor(() => expect(b.set).toHaveBeenCalled());
    expect(b.validate.mock.calls[0][0] as RoutingConfig).toEqual(
      expect.objectContaining({ routing: expect.objectContaining({ default: { engine: "ollama", model: "deepseek-ai/DeepSeek-V3:latest" } }) }),
    );
    expect((await screen.findByTestId("routing-status")).textContent).toBe("Applied 1 route.");
  });

  it("keeping the current routing writes nothing", async () => {
    const b = stubBridge({ engineModels: ["deepseek-ai/DeepSeek-V3:latest"] });
    render(<LoadoutApply catalog={catalog} state={equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3")} />);
    await screen.findByTestId("change-default");
    fireEvent.click(screen.getByTestId("apply-routing"));
    fireEvent.click(screen.getByTestId("routing-confirm-no"));
    expect(screen.queryByTestId("routing-confirm")).toBeNull();
    expect(b.validate).not.toHaveBeenCalled();
    expect(b.set).not.toHaveBeenCalled();
  });

  it("a validation refusal is shown by file path and set is never called", async () => {
    const b = stubBridge({
      engineModels: ["deepseek-ai/DeepSeek-V3:latest"],
      validate: async () => [{ path: "routing.default.engine", message: "unknown engine 'ollama'" }],
    });
    render(<LoadoutApply catalog={catalog} state={equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3")} />);
    await screen.findByTestId("change-default");
    fireEvent.click(screen.getByTestId("apply-routing"));
    fireEvent.click(screen.getByTestId("routing-confirm-yes"));
    const issue = await screen.findByTestId("routing-issue");
    expect(issue.textContent).toContain("routing.default.engine");
    expect(b.set).not.toHaveBeenCalled();
  });

  it("unmatched MODEL: nothing to apply until an explicit override is chosen; then it routes through it", async () => {
    const b = stubBridge({ engineModels: ["qwen3:8b"] });
    render(<LoadoutApply catalog={catalog} state={equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3")} />);
    await screen.findByTestId("unmatched-default");
    expect(screen.queryByTestId("change-default")).toBe(null);
    expect((screen.getByTestId("apply-routing") as HTMLButtonElement).disabled).toBe(true); // no silent mapping

    fireEvent.change(screen.getByLabelText("engine+model for default"), { target: { value: "ollama qwen3:8b" } });
    await screen.findByTestId("change-default");
    fireEvent.click(screen.getByTestId("apply-routing"));
    fireEvent.click(screen.getByTestId("routing-confirm-yes"));
    await waitFor(() => expect(b.set).toHaveBeenCalled());
    const written = b.set.mock.calls[0][0] as RoutingConfig;
    expect(written.routing.default).toEqual({ engine: "ollama", model: "qwen3:8b" });
  });
});

describe("LoadoutApply — skills and leftovers", () => {
  // The real-skill fetch/install flow lives in LoadoutApplyAcquire.test.tsx.
  it("TOOL/PLUGIN items land in manual steps, not in routing or skills", async () => {
    stubBridge();
    let st = emptyLoadout(catalog);
    st = equip(st, "gloves", catalog.items.gloves[0].id);
    st = equip(st, "amulet", catalog.items.amulet[0].id);
    render(<LoadoutApply catalog={catalog} state={st} />);
    const row = await screen.findByTestId(`manual-${catalog.items.gloves[0].id}`);
    expect(row.textContent).toContain("README");
    expect(await screen.findByTestId(`manual-${catalog.items.amulet[0].id}`)).toBeTruthy();
    expect(screen.queryByTestId(/^change-/)).toBe(null);
    expect(screen.queryByTestId(/^skill-/)).toBe(null);
  });

  it("states the Pioneer roster tie truthfully: roles keep their own rows; this card writes default + belt", async () => {
    stubBridge();
    render(<LoadoutApply catalog={catalog} state={emptyLoadout(catalog)} />);
    const tie = await screen.findByTestId("roster-tie");
    for (const role of ["coder", "architect", "devops", "researcher", "analyst", "verifier", "coordinator"]) {
      expect(tie.textContent).toContain(role);
    }
    expect(tie.textContent).toContain("Everything else");
    expect(tie.textContent).toContain("own rows"); // no claim that roles inherit `default`
  });

  it("without the bridge the card says so plainly and plans nothing", () => {
    render(<LoadoutApply catalog={catalog} state={emptyLoadout(catalog)} />);
    expect(screen.getByText(/Memex Desktop bridge/)).toBeTruthy();
    expect(screen.queryByTestId("section-routing")).toBe(null);
  });
});
