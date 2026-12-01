// @vitest-environment jsdom
/**
 * Acquisition from the Apply card: real skills fetched from GitHub at a pinned commit,
 * models pulled in place, and items acquired earlier that have since disappeared.
 *
 * The invariants: equipping downloads nothing; Apply is the only trigger; a bundle of
 * skills downloads nothing until the user chooses; every failure is shown and records
 * nothing as acquired; a moved or deleted source can be replaced with a new URL.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LoadoutApply } from "./LoadoutApply";
import { loadCatalog } from "../../lib/catalog";
import { emptyLoadout, equip } from "../../lib/loadout";
import { skillSlug } from "../../lib/buildsheet";
import type { RoutingConfig, RoutingIssue } from "../../../electron/routing-config";

const { catalog } = loadCatalog();
if (!catalog) throw new Error("catalog must parse");

const TABLE: RoutingConfig = {
  runStyle: "single",
  engines: { ollama: { kind: "ollama", baseUrl: "http://127.0.0.1:11434" } },
  routing: {},
};
const SHA = "b".repeat(40);
const chest = catalog.items.chest![0]!;
const slug = skillSlug(chest.id);
const equipChest = () => equip(emptyLoadout(catalog), "chest", chest.id);
const weaponState = () => equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3");

type Impl = {
  engineModels?: string[];
  installedSkills?: string[];
  list?: (repo: string) => Promise<unknown>;
  fetch?: (repo: string, sha: string, dir: string) => Promise<unknown>;
  install?: (p: { slug: string; files: Array<{ path: string; content: string }>; source: { repo: string; sha: string; dir: string } }) => Promise<unknown>;
  pullModel?: (url: string, model: string) => Promise<{ ok: boolean; error?: string }>;
};

function stubBridge(impl: Impl = {}) {
  const models: string[] = [...(impl.engineModels ?? [])];
  const installed: string[] = [...(impl.installedSkills ?? [])];
  const set = vi.fn(async (next: RoutingConfig) => ({ ok: true, routing: next, issues: [] }));
  const validate = vi.fn(async (_n: unknown): Promise<RoutingIssue[]> => []);
  const list = vi.fn(impl.list ?? (async (repo: string) => ({ ok: true, repo, sha: SHA, truncated: false, skills: [{ dir: "", name: "one", fileCount: 1 }] })));
  const fetchFiles = vi.fn(impl.fetch ?? (async (repo: string, sha: string, dir: string) => ({ ok: true, repo, sha, dir, files: [{ path: "SKILL.md", content: "# real skill" }], skipped: [] })));
  const install = vi.fn(impl.install ?? (async (p: { slug: string; files: Array<{ path: string }> }) => {
    installed.push(p.slug);
    return { ok: true, written: p.files.map(f => f.path), replaced: false };
  }));
  const pullModel = vi.fn(impl.pullModel ?? (async (_url: string, model: string) => {
    models.push(model.includes(":") ? model : `${model}:latest`);
    return { ok: true };
  }));
  window.memex = {
    isDesktop: true,
    routing: { get: async () => ({ routing: TABLE, errors: [] }), set, validate, runMap: async () => ({}) },
    engines: {
      list: async () => [{ id: "ollama", kind: "ollama", baseUrl: "http://127.0.0.1:11434" }],
      models: async () => models.map(model => ({ engineId: "ollama", engineKind: "ollama" as const, engineLabel: "ollama", model })),
    },
    fs: {
      readDir: async (path: string) => path.endsWith("/.agents/skills")
        ? installed.map(name => ({ name, path: `${path}/${name}`, isDir: true }))
        : [{ name: "SKILL.md", path: `${path}/SKILL.md`, isDir: false }],
    },
    skillRepo: { list, fetch: fetchFiles, install },
    localLlm: { pullModel },
    path: async () => "C:/home/tester",
  } as unknown as typeof window.memex;
  return { set, list, fetchFiles, install, pullModel };
}

afterEach(() => { cleanup(); delete window.memex; });

describe("skills: real fetch from GitHub", () => {
  it("equipping alone fetches nothing; Apply fetches the real skill at a pinned commit and installs it once", async () => {
    const b = stubBridge();
    const acquired = vi.fn();
    render(<LoadoutApply catalog={catalog} state={equipChest()} onAcquired={acquired} />);
    await screen.findByTestId(`skill-${slug}`);
    expect(b.list).not.toHaveBeenCalled();
    expect(screen.getByTestId(`skill-${slug}`).textContent).toContain(`will be fetched from ${chest.id}`);

    fireEvent.click(screen.getByTestId("apply-skills"));
    await waitFor(() => expect(b.install).toHaveBeenCalledTimes(1));
    expect(b.list).toHaveBeenCalledWith(chest.id);
    expect(b.fetchFiles).toHaveBeenCalledWith(chest.id, SHA, "");
    expect(b.install.mock.calls[0]![0]).toMatchObject({ slug, files: [{ path: "SKILL.md", content: "# real skill" }], source: { repo: chest.id, sha: SHA, dir: "" } });
    expect((await screen.findByTestId(`skill-row-${slug}`)).textContent).toContain(`${chest.id}@${SHA.slice(0, 7)}`);
    expect(acquired).toHaveBeenCalledWith(chest.id, expect.objectContaining({ kind: "skill", repo: chest.id, sha: SHA, folder: slug }));
  });

  it("a skill that is already installed is not fetched again", async () => {
    const b = stubBridge({ installedSkills: [slug] });
    render(<LoadoutApply catalog={catalog} state={equipChest()} />);
    await waitFor(() => expect(screen.getByTestId(`skill-${slug}`).textContent).toContain("installed"));
    expect((screen.getByTestId("apply-skills") as HTMLButtonElement).disabled).toBe(true);
    expect(b.list).not.toHaveBeenCalled();
  });

  it("a repo that bundles several skills downloads nothing until the user chooses", async () => {
    const b = stubBridge({
      list: async (repo: string) => ({ ok: true, repo, sha: SHA, truncated: false, skills: [
        { dir: "skills/pdf", name: "pdf", fileCount: 3 }, { dir: "skills/docx", name: "docx", fileCount: 2 },
      ] }),
    });
    render(<LoadoutApply catalog={catalog} state={equipChest()} />);
    await screen.findByTestId(`skill-${slug}`);
    fireEvent.click(screen.getByTestId("apply-skills"));
    await screen.findByTestId(`skill-install-picked-${slug}`);
    expect(b.fetchFiles).not.toHaveBeenCalled();
    expect((screen.getByTestId(`skill-install-picked-${slug}`) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId(`skill-pick-${slug}-skills/pdf`));
    fireEvent.click(screen.getByTestId(`skill-install-picked-${slug}`));
    await waitFor(() => expect(b.install).toHaveBeenCalledTimes(1));
    expect(b.fetchFiles).toHaveBeenCalledTimes(1);
    expect(b.fetchFiles).toHaveBeenCalledWith(chest.id, SHA, "skills/pdf");
    expect(b.install.mock.calls[0]![0]).toMatchObject({ slug: `${slug}--pdf` });
  });

  it("a repo with no SKILL.md installs nothing, says so, and offers another source", async () => {
    const b = stubBridge({ list: async (repo: string) => ({ ok: true, repo, sha: SHA, truncated: false, skills: [] }) });
    render(<LoadoutApply catalog={catalog} state={equipChest()} />);
    await screen.findByTestId(`skill-${slug}`);
    fireEvent.click(screen.getByTestId("apply-skills"));
    expect((await screen.findByTestId(`skill-row-${slug}`)).textContent).toContain("no SKILL.md");
    expect(b.install).not.toHaveBeenCalled();
    expect(screen.getByTestId(`skill-source-${slug}`)).toBeTruthy();
  });

  it("a permission denial is shown and nothing is recorded as acquired", async () => {
    const acquired = vi.fn();
    stubBridge({ install: async () => ({ ok: false, reason: "Permission denied" }) });
    render(<LoadoutApply catalog={catalog} state={equipChest()} onAcquired={acquired} />);
    await screen.findByTestId(`skill-${slug}`);
    fireEvent.click(screen.getByTestId("apply-skills"));
    expect((await screen.findByTestId(`skill-row-${slug}`)).textContent).toContain("Permission denied");
    expect(acquired).not.toHaveBeenCalled();
  });
});

describe("items that were acquired and are no longer where they were put", () => {
  const skillLedger = (over: Record<string, unknown> = {}) => ({
    [chest.id]: { kind: "skill" as const, repo: "old-owner/old-repo", sha: "c".repeat(40), dir: "skills/x", folder: slug, at: "2026-10-01T00:00:00Z", ...over },
  });

  it("a skill whose folder is gone is surfaced and can be reinstalled from where it came from", async () => {
    const b = stubBridge({ installedSkills: [] });
    render(<LoadoutApply catalog={catalog} state={equipChest()} ledger={skillLedger()} />);
    const panel = await screen.findByTestId("needs-attention");
    expect(panel.textContent).toContain("old-owner/old-repo/skills/x");
    expect(b.list).not.toHaveBeenCalled(); // surfaced, not silently re-fetched

    fireEvent.click(screen.getByTestId(`skill-reinstall-${slug}`));
    await waitFor(() => expect(b.list).toHaveBeenCalledWith("old-owner/old-repo"));
  });

  it("when the recorded source is gone the user can give a new URL, which is parsed and used", async () => {
    const b = stubBridge({
      list: async (repo: string) => repo === "old-owner/old-repo"
        ? { ok: false, reason: "Repository not found (or private)." }
        : { ok: true, repo, sha: SHA, truncated: false, skills: [{ dir: "skills/x", name: "x", fileCount: 1 }] },
    });
    const acquired = vi.fn();
    render(<LoadoutApply catalog={catalog} state={equipChest()} ledger={skillLedger()} onAcquired={acquired} />);
    fireEvent.click(await screen.findByTestId(`skill-reinstall-${slug}`));
    expect((await screen.findByTestId(`skill-row-${slug}`)).textContent).toContain("not found");

    fireEvent.change(screen.getByTestId(`skill-source-${slug}`), { target: { value: "https://github.com/new-owner/new-repo/tree/main/skills/x" } });
    fireEvent.click(screen.getByTestId(`skill-source-go-${slug}`));
    await waitFor(() => expect(b.install).toHaveBeenCalledTimes(1));
    expect(b.list).toHaveBeenLastCalledWith("new-owner/new-repo");
    expect(acquired).toHaveBeenCalledWith(chest.id, expect.objectContaining({ repo: "new-owner/new-repo", dir: "skills/x" }));
  });

  it("an unusable URL is refused with a reason before any request", async () => {
    const b = stubBridge();
    render(<LoadoutApply catalog={catalog} state={equipChest()} ledger={skillLedger({ repo: "o/r", dir: "" })} />);
    await screen.findByTestId("needs-attention");
    fireEvent.change(screen.getByTestId(`skill-source-${slug}`), { target: { value: "https://gitlab.com/o/r" } });
    fireEvent.click(screen.getByTestId(`skill-source-go-${slug}`));
    expect((await screen.findByTestId(`skill-row-${slug}`)).textContent).toContain("Only github.com");
    expect(b.list).not.toHaveBeenCalled();
  });

  it("a model the engine no longer serves is surfaced with where it was", async () => {
    stubBridge({ engineModels: ["qwen3:8b"] });
    const ledger = { "deepseek-ai/DeepSeek-V3": { kind: "model" as const, engine: "ollama", model: "ds:v3", at: "t" } };
    render(<LoadoutApply catalog={catalog} state={weaponState()} ledger={ledger} />);
    expect((await screen.findByTestId("needs-attention")).textContent).toContain("was ollama/ds:v3");
  });

  it("nothing is flagged for an item that was simply never acquired", async () => {
    stubBridge({ engineModels: ["qwen3:8b"] });
    render(<LoadoutApply catalog={catalog} state={weaponState()} ledger={{}} />);
    await screen.findByTestId("unmatched-default");
    expect(screen.queryByTestId("needs-attention")).toBeNull();
  });
});

describe("models: pull in place", () => {
  it("an unmatched model can be pulled here, and is then selected and recorded", async () => {
    const b = stubBridge({ engineModels: ["qwen3:8b"] });
    const acquired = vi.fn();
    render(<LoadoutApply catalog={catalog} state={weaponState()} onAcquired={acquired} />);
    await screen.findByTestId("unmatched-default");
    expect((screen.getByTestId("pull-default") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("pull-tag-default"), { target: { value: "llama3:8b" } });
    fireEvent.click(screen.getByTestId("pull-default"));

    await waitFor(() => expect(b.pullModel).toHaveBeenCalledWith("http://127.0.0.1:11434", "llama3:8b"));
    expect((await screen.findByTestId("pull-status-default")).textContent).toContain("Pulled llama3:8b and selected it");
    expect((await screen.findByTestId("change-default")).textContent).toContain("ollama/llama3:8b");
    expect(acquired).toHaveBeenCalledWith("deepseek-ai/DeepSeek-V3", { kind: "model", engine: "ollama", model: "llama3:8b", at: expect.any(String) });
  });

  it("a failed pull is shown and selects nothing", async () => {
    stubBridge({ engineModels: ["qwen3:8b"], pullModel: async () => ({ ok: false, error: "model not found" }) });
    render(<LoadoutApply catalog={catalog} state={weaponState()} />);
    await screen.findByTestId("unmatched-default");
    fireEvent.change(screen.getByTestId("pull-tag-default"), { target: { value: "nope:1b" } });
    fireEvent.click(screen.getByTestId("pull-default"));
    expect((await screen.findByTestId("pull-status-default")).textContent).toContain("Pull failed: model not found");
    expect(screen.queryByTestId("change-default")).toBeNull();
  });

  it("applying routing records where the model now lives", async () => {
    stubBridge({ engineModels: ["deepseek-ai/DeepSeek-V3:latest"] });
    const acquired = vi.fn();
    render(<LoadoutApply catalog={catalog} state={weaponState()} onAcquired={acquired} />);
    await screen.findByTestId("change-default");
    fireEvent.click(screen.getByTestId("apply-routing"));
    fireEvent.click(screen.getByTestId("routing-confirm-yes"));
    await waitFor(() => expect(acquired).toHaveBeenCalledWith("deepseek-ai/DeepSeek-V3", expect.objectContaining({ kind: "model", engine: "ollama", model: "deepseek-ai/DeepSeek-V3:latest" })));
  });
});

describe("the Apply bar", () => {
  const withRoutableModel = () => equip(equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3"), "chest", chest.id);

  it("says what applying will do, then does routing and skills in one press", async () => {
    const b = stubBridge({ engineModels: ["deepseek-ai/DeepSeek-V3:latest"] });
    render(<LoadoutApply catalog={catalog} state={withRoutableModel()} />);
    await waitFor(() => expect(screen.getByTestId("apply-bar-summary").textContent).toContain("route 1 model and fetch 1 skill from GitHub"));

    fireEvent.click(screen.getByTestId("apply-all"));
    fireEvent.click(screen.getByTestId("routing-confirm-yes"));
    await waitFor(() => expect(b.set).toHaveBeenCalled());
    await waitFor(() => expect(b.install).toHaveBeenCalledTimes(1));
    expect((await screen.findByTestId("apply-bar-status")).textContent).toContain("routed 1 model");
  });

  it("goes back to 'nothing to apply' once the routes are written", async () => {
    stubBridge({ engineModels: ["deepseek-ai/DeepSeek-V3:latest"] });
    render(<LoadoutApply catalog={catalog} state={equip(emptyLoadout(catalog), "weapon", "deepseek-ai/DeepSeek-V3")} />);
    await waitFor(() => expect(screen.getByTestId("apply-bar-summary").textContent).toContain("route 1 model"));
    fireEvent.click(screen.getByTestId("apply-all"));
    fireEvent.click(screen.getByTestId("routing-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("apply-bar-summary").textContent).toContain("Nothing to apply"));
    expect((screen.getByTestId("apply-all") as HTMLButtonElement).disabled).toBe(true);
  });

  it("is disabled, and says so, when there is nothing to apply", async () => {
    stubBridge({ installedSkills: [slug] });
    render(<LoadoutApply catalog={catalog} state={equipChest()} />);
    await waitFor(() => expect(screen.getByTestId("apply-bar-summary").textContent).toContain("Nothing to apply"));
    expect((screen.getByTestId("apply-all") as HTMLButtonElement).disabled).toBe(true);
  });

  it("points at a model that needs the user's choice instead of guessing one", async () => {
    const b = stubBridge({ engineModels: ["qwen3:8b"] });
    render(<LoadoutApply catalog={catalog} state={weaponState()} />);
    const blockers = await screen.findByTestId("apply-bar-blockers");
    expect(blockers.textContent).toContain("1 model needs your choice");
    expect((screen.getByTestId("apply-all") as HTMLButtonElement).disabled).toBe(true); // nothing it may write
    expect(b.set).not.toHaveBeenCalled();
  });

  it("counts manual steps and items needing attention", async () => {
    stubBridge();
    let st = equip(emptyLoadout(catalog), "gloves", catalog.items.gloves![0]!.id);
    st = equip(st, "chest", chest.id);
    const ledger = { [chest.id]: { kind: "skill" as const, repo: "o/r", sha: "c".repeat(40), dir: "", folder: slug, at: "t" } };
    render(<LoadoutApply catalog={catalog} state={st} ledger={ledger} />);
    const blockers = await screen.findByTestId("apply-bar-blockers");
    expect(blockers.textContent).toContain("1 need");
    expect(blockers.textContent).toContain("1 manual step");
  });

  it("never bulk-fetches a skill that went missing; that goes through Needs attention", async () => {
    const b = stubBridge({ installedSkills: [] });
    const ledger = { [chest.id]: { kind: "skill" as const, repo: "o/r", sha: "c".repeat(40), dir: "", folder: slug, at: "t" } };
    render(<LoadoutApply catalog={catalog} state={equipChest()} ledger={ledger} />);
    await screen.findByTestId("needs-attention");
    expect((screen.getByTestId("apply-all") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("apply-skills") as HTMLButtonElement).disabled).toBe(true);
    expect(b.list).not.toHaveBeenCalled();
  });

  it("without the desktop bridge the bar is present but inert", () => {
    delete window.memex;
    render(<LoadoutApply catalog={catalog} state={equipChest()} />);
    expect(screen.getByTestId("apply-bar-summary").textContent).toContain("Not available here");
    expect((screen.getByTestId("apply-all") as HTMLButtonElement).disabled).toBe(true);
  });
});
