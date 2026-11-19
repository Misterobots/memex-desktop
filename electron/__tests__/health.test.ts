import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() }, BrowserWindow: class {} }));

import { checkHealth, setEngineStatusProvider } from "../health";
import type { EngineStatus } from "../engine-status";

const cfg = { getUrls: () => ({ agentRuntime: "http://127.0.0.1:8008", mempalace: "http://127.0.0.1:8010", ollama: "http://localhost:11434" }) } as never;
const eng = (over: Partial<EngineStatus> & { id: string }): EngineStatus => ({
  label: over.id, kind: "ollama", baseUrl: "http://127.0.0.1:11434", source: "configured", allowed: true, reachable: true, checkedAt: "t", ...over,
});

afterEach(() => { setEngineStatusProvider(null); vi.unstubAllGlobals(); });

describe("checkHealth", () => {
  it("reports Ollama connected through a GPU lane even though the profile URL is dead", async () => {
    const fetched: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { fetched.push(url); return { status: 200 } as Response; }));
    setEngineStatusProvider(async () => [
      eng({ id: "profile-ollama", source: "profile", reachable: false }),
      eng({ id: "lane", label: "RTX · GPU lane", source: "lane", managedGpuLane: true }),
    ]);
    const h = await checkHealth(cfg);
    expect(h.ollama).toBe("connected");
    expect(h.ollamaVia).toBe("RTX · GPU lane");
    expect(h.ollamaFix).toBe("");
    // the profile URL is no longer probed on its own
    expect(fetched.some((u) => u.endsWith("/api/tags"))).toBe(false);
  });

  it("only suggests starting Ollama when no engine exists or answers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200 }) as Response));
    setEngineStatusProvider(async () => []);
    const none = await checkHealth(cfg);
    expect(none.ollama).toBe("disconnected");
    expect(none.ollamaSuggestStart).toBe(true);
    expect(none.ollamaFix).toMatch(/Start Ollama/);

    setEngineStatusProvider(async () => [eng({ id: "lane", label: "GPU 0 lane", source: "lane", managedGpuLane: true, reachable: false })]);
    const laneDown = await checkHealth(cfg);
    expect(laneDown.ollamaSuggestStart).toBe(false);
    expect(laneDown.ollamaFix).toContain("GPU 0 lane");
    expect(laneDown.ollamaFix).toContain("Settings → GPU lanes");
  });

  it("passes force through to the provider and falls back to the profile probe without one", async () => {
    const provider = vi.fn(async (_force: boolean) => [] as EngineStatus[]);
    setEngineStatusProvider(provider);
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200 }) as Response));
    await checkHealth(cfg, undefined, true);
    expect(provider).toHaveBeenCalledWith(true);
    setEngineStatusProvider(null);
    const fetched: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { fetched.push(url); return { status: 200 } as Response; }));
    const legacy = await checkHealth(cfg);
    expect(legacy.ollama).toBe("connected");
    expect(fetched).toContain("http://localhost:11434/api/tags");
  });
});
