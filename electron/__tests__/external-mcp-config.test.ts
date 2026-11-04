import { beforeEach, describe, expect, it, vi } from "vitest";

const { secureStore, files } = vi.hoisted(() => ({ secureStore: { available: true }, files: new Map<string, string>() }));
vi.mock("fs", () => ({
  existsSync: (path: string) => files.has(path),
  readFileSync: (path: string) => {
    const content = files.get(path);
    if (content === undefined) throw new Error(`ENOENT: ${path}`);
    return content;
  },
  writeFileSync: (path: string, content: string) => { files.set(path, content); },
}));
vi.mock("path", () => ({ join: (...parts: string[]) => parts.join("/").replace(/\/\//g, "/") }));
vi.mock("crypto", () => ({ randomUUID: () => "generated-profile-id" }));
vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => secureStore.available,
    encryptString: (value: string) => Buffer.from(`mock:${value}`),
    decryptString: (value: Buffer) => value.toString().slice("mock:".length),
  },
}));

import { ConfigStore } from "../config-store";

const ROOT = "C:/mcp-config-test";
const CONFIG = `${ROOT}/config.json`;
function store() { return { root: ROOT, config: new ConfigStore(ROOT) }; }

beforeEach(() => {
  files.clear();
  secureStore.available = true;
});

describe("external MCP profile configuration", () => {
  it("validates server definitions, encrypts credentials, and hides them from renderer profiles", () => {
    const { config } = store();
    expect(() => config.setExternalMcpServers(config.getActiveId(), [{
      id: "bad-url", name: "Bad URL", transport: "streamable-http", url: "https://user:pass@example.com/mcp", enabled: true,
    }])).toThrow(/credentials in the headers/);

    const servers = config.setExternalMcpServers(config.getActiveId(), [{
      id: "rea", name: "REA", transport: "stdio", command: "node", args: ["server.js"],
      env: { TOKEN: "private-token-value" }, enabled: true,
    }]);
    expect(servers[0]).not.toHaveProperty("env");
    expect(config.getActivePublic().externalMcpServers?.[0]).not.toHaveProperty("env");

    const onDisk = files.get(CONFIG)!;
    expect(onDisk).not.toContain("private-token-value");
    expect(onDisk).toContain("enc:");
    const reloaded = new ConfigStore(ROOT);
    expect(reloaded.getActive().externalMcpServers?.[0]?.env).toEqual({ TOKEN: "private-token-value" });
  });

  it("does not downgrade saved credentials to plaintext when secure storage becomes unavailable", () => {
    const { config } = store();
    config.setExternalMcpServers(config.getActiveId(), [{
      id: "secret-server", name: "Secret server", transport: "stdio", command: "node", args: [],
      env: { TOKEN: "never-write-this-plaintext" }, enabled: true,
    }]);

    secureStore.available = false;
    expect(config.setActive(config.getActiveId())).toBe(true);
    const onDisk = files.get(CONFIG)!;
    expect(onDisk).not.toContain("never-write-this-plaintext");
    const persistedServer = JSON.parse(onDisk).profiles.find((p: { id: string }) => p.id === config.getActiveId()).externalMcpServers[0];
    expect(persistedServer).not.toHaveProperty("env");
  });

  it("rejects duplicate IDs, invalid arguments, and unsupported transports", () => {
    const { config } = store();
    const profileId = config.getActiveId();
    const server = { id: "same", name: "Same", transport: "stdio", command: "node", args: [], enabled: true };
    expect(() => config.setExternalMcpServers(profileId, [server, server])).toThrow(/unique/);
    expect(() => config.setExternalMcpServers(profileId, [{ ...server, args: ["bad\nargument"] }])).toThrow(/arguments/);
    expect(() => config.setExternalMcpServers(profileId, [{ ...server, transport: "sse" }])).toThrow(/unsupported transport/);
  });
});
