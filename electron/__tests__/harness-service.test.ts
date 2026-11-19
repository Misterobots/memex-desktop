import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigStore } from "../config-store";

vi.mock("electron", () => ({ app: {}, safeStorage: {} }));
vi.mock("crypto", () => ({ randomBytes: vi.fn() }));
vi.mock("fs", () => ({}));
vi.mock("path", () => ({}));
vi.mock("../harness-supervisor-node", () => ({ nodeDeps: vi.fn() }));
vi.mock("../runtime-provisioner-node", () => ({ nodeProvisionDeps: vi.fn() }));
vi.mock("../identity", () => ({ getCurrentUid: () => "test-user" }));

import { HarnessService } from "../harness-service";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("managed external MCP status", () => {
  it("uses the live managed runtime address and keeps its auth header in the main process", async () => {
    const service = new HarnessService({} as ConfigStore, () => null);
    const headersFor = vi.fn(() => ({ Authorization: "Bearer launch-secret" }));
    (service as any).supervisor = {
      status: () => ({ state: "ready", baseUrl: "http://127.0.0.1:58096" }),
      headersFor,
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ servers: [{ id: "ha", name: "Home Assistant", enabled: true, connected: true, toolCount: 4 }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await service.getExternalMcpStatus();

    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:58096/api/v1/mcp/external/status", expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: "Bearer launch-secret",
        "X-authentik-uid": "test-user",
        "X-authentik-username": "test-user",
        "X-desktop-client": "memex-desktop",
      }),
    }));
    expect(headersFor).toHaveBeenCalledWith("http://127.0.0.1:58096/api/v1/mcp/external/status");
    expect(result).toMatchObject({ servers: [{ id: "ha", connected: true, toolCount: 4 }] });
    expect(JSON.stringify(result)).not.toContain("launch-secret");
  });

  it("reports the harness state instead of attempting an MCP request when the runtime is not ready", async () => {
    const service = new HarnessService({} as ConfigStore, () => null);
    (service as any).supervisor = { status: () => ({ state: "starting", baseUrl: null }) };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(service.getExternalMcpStatus()).resolves.toEqual({ error: "Managed runtime is starting; external MCP status is unavailable." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports MCP status HTTP failures distinctly", async () => {
    const service = new HarnessService({} as ConfigStore, () => null);
    (service as any).supervisor = {
      status: () => ({ state: "ready", baseUrl: "http://127.0.0.1:58096" }),
      headersFor: () => ({ Authorization: "Bearer launch-secret" }),
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unauthorized", { status: 401 })));

    await expect(service.getExternalMcpStatus()).resolves.toEqual({ error: "MCP status request returned HTTP 401." });
  });
});

describe("profile configuration restart", () => {
  it.each([
    { managed: false, environment: "1", restart: true },
    { managed: true, environment: "", restart: true },
    { managed: false, environment: "", restart: false },
  ])("honors startup opt-in: $managed / $environment", async ({ managed, environment, restart }) => {
    vi.stubEnv("MEMEX_MANAGED_HARNESS", environment);
    const servers = [{ id: "fixture", enabled: true }];
    const config = {
      getHarnessSettings: () => ({ managed }),
      getActiveId: () => "local",
      setExternalMcpServers: vi.fn(() => servers),
    } as unknown as ConfigStore;
    const service = new HarnessService(config, () => null);
    const stop = vi.spyOn(service, "stop").mockResolvedValue();
    const start = vi.spyOn(service, "startIfEnabled").mockResolvedValue({ state: "disabled" });

    await service.setExternalMcpServers(servers);

    expect(config.setExternalMcpServers).toHaveBeenCalledWith("local", servers);
    expect(stop).toHaveBeenCalledTimes(restart ? 1 : 0);
    expect(start).toHaveBeenCalledTimes(restart ? 1 : 0);
    if (restart) expect(stop.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
  });
});
