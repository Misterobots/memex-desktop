import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigStore } from "../config-store";

vi.mock("electron", () => ({ app: {}, safeStorage: {} }));
vi.mock("crypto", () => ({ randomBytes: vi.fn() }));
vi.mock("fs", () => ({}));
vi.mock("path", () => ({}));
vi.mock("../harness-supervisor-node", () => ({ nodeDeps: vi.fn() }));
vi.mock("../runtime-provisioner-node", () => ({ nodeProvisionDeps: vi.fn() }));

import { HarnessService } from "../harness-service";

afterEach(() => vi.unstubAllEnvs());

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
