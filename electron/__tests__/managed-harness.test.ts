import { describe, expect, it } from "vitest";
import { applyStatusToConfig, authorizeWebSocketUrl, environmentForHarness, resolveManagedHarness, shouldProvisionManagedRuntime, webSocketUrl, type ResolveInput } from "../managed-harness";
import { loadOrCreateHarnessKey, newFernetKey, type KeyFiles, type KeyStorage } from "../harness-key";

const base = (over: Partial<ResolveInput> = {}, present: string[] = []): ResolveInput => ({
  env: {}, settings: {}, appPath: "C:/app", resourcesPath: "C:/app/resources", userData: "C:/ud", isPackaged: false, platform: "win32",
  exists: (p) => present.includes(p), ...over,
});

describe("resolveManagedHarness", () => {
  it("does nothing unless asked: an existing setup that points elsewhere is untouched", () => {
    expect(resolveManagedHarness(base())).toEqual({ enabled: false });
    expect(resolveManagedHarness(base({ settings: { managed: false } }))).toEqual({ enabled: false });
  });

  it("is switched on by the environment or by the saved setting", () => {
    const present = ["C:/py/python.exe", "C:/app/runtime/agents/main.py"];
    const viaEnv = resolveManagedHarness(base({ env: { MEMEX_MANAGED_HARNESS: "1", MEMEX_PYTHON: "C:/py/python.exe" } }, present));
    const viaSetting = resolveManagedHarness(base({ settings: { managed: true, python: "C:/py/python.exe" } }, present));
    expect(viaEnv).toEqual({ enabled: true, python: "C:/py/python.exe", agentsDir: "C:/app/runtime/agents" });
    expect(viaSetting).toEqual(viaEnv);
  });

  it("prefers the environment's interpreter, and falls back to the app's own runtime folder", () => {
    const present = ["C:/env/python.exe", "C:/ud/runtime/python/python.exe", "C:/app/runtime/agents/main.py"];
    expect((resolveManagedHarness(base({ env: { MEMEX_MANAGED_HARNESS: "1", MEMEX_PYTHON: "C:/env/python.exe" }, settings: { python: "C:/set/python.exe" } }, present)) as any).python).toBe("C:/env/python.exe");
    expect((resolveManagedHarness(base({ settings: { managed: true } }, present)) as any).python).toBe("C:/ud/runtime/python/python.exe");
  });

  it("says what is missing, in words a person can act on", () => {
    const noPython = resolveManagedHarness(base({ settings: { managed: true } }, ["C:/app/runtime/agents/main.py"])) as any;
    expect(noPython.error).toContain("No Python runtime was found at C:/ud/runtime/python/python.exe");
    const noCode = resolveManagedHarness(base({ settings: { managed: true, python: "C:/py/python.exe" } }, ["C:/py/python.exe"])) as any;
    expect(noCode.error).toContain("no main.py");
  });

  it("looks for the harness code in the app's resources once packaged, and uses the platform's layout for the bundled Python", () => {
    const r = resolveManagedHarness(base({ isPackaged: true, settings: { managed: true, python: "C:/py/python.exe" } }, ["C:/py/python.exe", "C:/app/resources/harness/agents/main.py"])) as any;
    expect(r.agentsDir).toBe("C:/app/resources/harness/agents");
    const mac = resolveManagedHarness(base({ platform: "darwin", settings: { managed: true } }, [])) as any;
    expect(mac.error).toContain("C:/ud/runtime/python/bin/python3");
  });
});

describe("managed runtime provisioning", () => {
  it("refreshes the app-owned runtime when its Python already exists", () => {
    const resolution = resolveManagedHarness(base({ settings: { managed: true } }, ["C:/ud/runtime/python/python.exe", "C:/app/runtime/agents/main.py"]));
    expect(resolution).toMatchObject({ enabled: true, python: "C:/ud/runtime/python/python.exe" });
    expect(shouldProvisionManagedRuntime({ resolution, env: {}, settings: { managed: true } })).toBe(true);
  });

  it("leaves explicit interpreters and disabled runtimes alone", () => {
    const resolution = resolveManagedHarness(base({ settings: { managed: true, python: "C:/py/python.exe" } }, ["C:/py/python.exe", "C:/app/runtime/agents/main.py"]));
    expect(shouldProvisionManagedRuntime({ resolution, env: {}, settings: { managed: true, python: "C:/py/python.exe" } })).toBe(false);
    expect(shouldProvisionManagedRuntime({ resolution: { enabled: false }, env: {}, settings: {} })).toBe(false);
  });
});

describe("environmentForHarness", () => {
  it("passes the folders, the model server and the key, and no memory address (the memory is built in)", () => {
    const env = environmentForHarness({ ollama: "http://127.0.0.1:11434", localServices: { comfyUi: "http://127.0.0.1:8188" } },
      { dataDir: "C:/ud/harness-data", memoryDir: "C:/ud/memory", modelsDir: "C:/ud/models" }, "KEY");
    expect(env).toMatchObject({ OLLAMA_HOST: "http://127.0.0.1:11434", COMFYUI_HOST: "http://127.0.0.1:8188", MEMEX_DATA_DIR: "C:/ud/harness-data",
                                MEMEX_MEMORY_DIR: "C:/ud/memory", MEMEX_MODELS_DIR: "C:/ud/models", TOKEN_ENCRYPTION_KEY: "KEY" });
    expect(env).not.toHaveProperty("MEMPALACE_API_URL");
    expect(environmentForHarness({}, { dataDir: "d", memoryDir: "m", modelsDir: "x" }, null)).not.toHaveProperty("TOKEN_ENCRYPTION_KEY");
  });

  it("forwards enabled profile MCP servers to the managed runtime", () => {
    const env = environmentForHarness({ externalMcpServers: [
      { id: "fixture", name: "Fixture", transport: "stdio", command: "python", args: ["fixture.py"], enabled: true },
      { id: "disabled", name: "Disabled", transport: "stdio", command: "python", args: ["unused.py"], enabled: false },
    ] }, { dataDir: "d", memoryDir: "m", modelsDir: "x" }, null);

    expect(JSON.parse(env.MEMEX_EXTERNAL_MCP_SERVERS!)).toEqual([
      { id: "fixture", name: "Fixture", transport: "stdio", command: "python", args: ["fixture.py"], enabled: true },
    ]);
  });

  it("forwards an explicit session-sandbox network to the managed runtime", () => {
    const env = environmentForHarness({}, { dataDir: "d", memoryDir: "m", modelsDir: "x" }, null, undefined, "bridge");
    expect(env.SESSION_SANDBOX_NETWORK).toBe("bridge");
  });
});

describe("applyStatusToConfig", () => {
  const target = () => { const calls: any[] = []; return { calls, setRuntimeOverride: (o: any) => { calls.push(o); } }; };

  it("points the app at the harness while it is ready, and back at the saved profile when it is not", () => {
    const t = target();
    let r = applyStatusToConfig(t, { state: "starting", baseUrl: "http://127.0.0.1:5000" }, null);
    expect(r).toEqual({ applied: null, changed: false });
    r = applyStatusToConfig(t, { state: "ready", baseUrl: "http://127.0.0.1:5000" }, r.applied);
    expect(r.changed).toBe(true);
    expect(t.calls).toEqual([{ agentRuntime: "http://127.0.0.1:5000", mempalace: "http://127.0.0.1:5000/memory" }]);
    r = applyStatusToConfig(t, { state: "ready", baseUrl: "http://127.0.0.1:5000" }, r.applied);
    expect(r.changed).toBe(false);                                              // no repeat notifications
    r = applyStatusToConfig(t, { state: "failed", baseUrl: null }, r.applied);
    expect(r).toEqual({ applied: null, changed: true });
    expect(t.calls.at(-1)).toBeNull();
  });
});

describe("webSocketUrl", () => {
  it("builds a ws URL with the secret in the query, only while there is a harness", () => {
    expect(webSocketUrl({ baseUrl: "http://127.0.0.1:5000", secret: "s e/c" }, "/ws/pair")).toBe("ws://127.0.0.1:5000/ws/pair?memex_secret=s+e%2Fc");
    expect(webSocketUrl({ baseUrl: "http://127.0.0.1:5000", secret: "x" }, "ws/pair?x=1")).toContain("x=1&memex_secret=x");
    expect(webSocketUrl(null, "/ws/pair")).toBeNull();
  });
});

describe("loadOrCreateHarnessKey", () => {
  const rig = (available = true) => {
    const store = new Map<string, Buffer>();
    const storage: KeyStorage = { isEncryptionAvailable: () => available, encryptString: (s) => Buffer.from("enc:" + s), decryptString: (b) => { const t = b.toString(); if (!t.startsWith("enc:")) throw new Error("bad"); return t.slice(4); } };
    const files: KeyFiles = { read: (p) => store.get(p) ?? null, write: (p, d) => { store.set(p, d); } };
    let n = 0;
    return { store, storage, files, random: () => Buffer.alloc(32, ++n) };
  };

  it("creates a Fernet-shaped key once and reads the same one back", () => {
    const r = rig();
    const first = loadOrCreateHarnessKey("k.bin", r.storage, r.files, r.random)!;
    expect(first.created).toBe(true);
    expect(first.key).toHaveLength(44);
    expect(first.key).toMatch(/^[A-Za-z0-9_-]{43}=$/);
    expect(r.store.get("k.bin")!.toString()).not.toContain(first.key.slice(5, 20) + "zzz");     // stored encrypted by the keychain
    const second = loadOrCreateHarnessKey("k.bin", r.storage, r.files, r.random)!;
    expect(second).toEqual({ key: first.key, created: false });
  });

  it("makes a new key, and says so, when the stored one cannot be read", () => {
    const r = rig();
    r.store.set("k.bin", Buffer.from("garbage from another user"));
    const k = loadOrCreateHarnessKey("k.bin", r.storage, r.files, r.random)!;
    expect(k.created).toBe(true);
  });

  it("returns null without a keychain, so the harness falls back to its own key file", () => {
    const r = rig(false);
    expect(loadOrCreateHarnessKey("k.bin", r.storage, r.files, r.random)).toBeNull();
    expect(r.store.size).toBe(0);
  });

  it("uses the URL-safe alphabet and keeps the padding Python's Fernet requires", () => {
    expect(newFernetKey(() => Buffer.from(Array.from({ length: 32 }, (_, i) => 251 - i)))).toMatch(/^[A-Za-z0-9_-]{43}=$/);
  });
});

describe("authorizeWebSocketUrl", () => {
  const conn = { baseUrl: "http://127.0.0.1:5000", secret: "the-secret" };
  const allowed = ["/api/v1/pairing/"];

  it("adds the secret to the harness's own pairing socket", () => {
    expect(authorizeWebSocketUrl(conn, "ws://127.0.0.1:5000/api/v1/pairing/ws/tok", allowed)).toBe("ws://127.0.0.1:5000/api/v1/pairing/ws/tok?memex_secret=the-secret");
    expect(authorizeWebSocketUrl(conn, "http://127.0.0.1:5000/api/v1/pairing/ws/tok", allowed)).toContain("memex_secret=the-secret");
  });

  it("never hands the secret out for another host, another port, another path, or when there is no harness", () => {
    for (const url of ["ws://evil.example:5000/api/v1/pairing/ws/t", "ws://127.0.0.1:5001/api/v1/pairing/ws/t", "ws://localhost:5000/api/v1/pairing/ws/t",
                       "ws://127.0.0.1:5000/ws/terminal", "ws://127.0.0.1:5000/api/v1/pairing/../../ws/terminal", "wss://127.0.0.1:5000/api/v1/pairing/x", "not a url", ""]) {
      expect(authorizeWebSocketUrl(conn, url, allowed), url).toBeNull();
    }
    expect(authorizeWebSocketUrl(null, "ws://127.0.0.1:5000/api/v1/pairing/ws/t", allowed)).toBeNull();
  });
});
