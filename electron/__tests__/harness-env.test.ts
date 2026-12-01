import { describe, expect, it } from "vitest";
import { buildHarnessEnv, HARNESS_ENV_KEYS } from "../harness-env";

const base = { agentRuntime: "http://127.0.0.1:8008", mempalace: "", ollama: undefined, localServices: undefined };

describe("buildHarnessEnv", () => {
  it("passes nothing for an empty profile, so the harness keeps its own loopback defaults", () => {
    expect(buildHarnessEnv({ agentRuntime: "", mempalace: "" })).toEqual({});
  });

  it("maps each setting to the variable the harness reads", () => {
    const env = buildHarnessEnv(
      { agentRuntime: "http://127.0.0.1:8008/", mempalace: "http://127.0.0.1:9000", ollama: "http://127.0.0.1:11434/",
        localServices: { comfyUi: "http://127.0.0.1:8188" } },
      { memoryDir: "C:/data/memory", modelsDir: "C:/data/models", extractModel: " qwen3:14b ", openDesignUrl: "http://127.0.0.1:7456",
        secondaryOllamaUrl: "http://example.test:11434", sessionSandboxNetwork: " bridge ",
        allowedOllamaHosts: ["http://example.test:11434"] },
    );
    expect(env).toEqual({
      OLLAMA_HOST: "http://127.0.0.1:11434", SECONDARY_OLLAMA_HOST: "http://example.test:11434", MEMEX_ALLOWED_OLLAMA_HOSTS: "http://example.test:11434", MEMEX_EXTRACT_HOST: "http://127.0.0.1:11434",
      MEMEX_EXTRACT_MODEL: "qwen3:14b", MEMPALACE_API_URL: "http://127.0.0.1:9000", MEMEX_HARNESS_PORT: "8008",
      COMFYUI_HOST: "http://127.0.0.1:8188", OPEN_DESIGN_URL: "http://127.0.0.1:7456", MEMEX_MEMORY_DIR: "C:/data/memory", MEMEX_MODELS_DIR: "C:/data/models",
      SESSION_SANDBOX_NETWORK: "bridge",
    });
  });

  it("does not point the harness at its own built-in memory as if it were a separate service", () => {
    expect(buildHarnessEnv({ ...base, mempalace: "http://127.0.0.1:8008/memory" })).not.toHaveProperty("MEMPALACE_API_URL");
    expect(buildHarnessEnv({ ...base, mempalace: "http://127.0.0.1:8200" }).MEMPALACE_API_URL).toBe("http://127.0.0.1:8200");
  });

  it("chooses the harness port only when the harness is on this machine", () => {
    expect(buildHarnessEnv({ ...base, agentRuntime: "http://localhost:8123" }).MEMEX_HARNESS_PORT).toBe("8123");
    expect(buildHarnessEnv({ ...base, agentRuntime: "http://harness.example.test:8008" })).not.toHaveProperty("MEMEX_HARNESS_PORT");
  });

  it("only configures a host sandbox network when one is explicitly supplied", () => {
    expect(buildHarnessEnv({ agentRuntime: "", mempalace: "" })).not.toHaveProperty("SESSION_SANDBOX_NETWORK");
    expect(buildHarnessEnv({ agentRuntime: "", mempalace: "" }, { sessionSandboxNetwork: "bridge" }).SESSION_SANDBOX_NETWORK).toBe("bridge");
  });

  it("drops values that are not http(s) addresses instead of passing junk through", () => {
    const env = buildHarnessEnv({ agentRuntime: "ftp://x", mempalace: "not a url", ollama: "javascript:alert(1)", localServices: { comfyUi: "   " } });
    expect(env).toEqual({});
  });

  it("passes the data folder and the harness's own encryption key only when the caller supplies them", () => {
    expect(buildHarnessEnv(base)).not.toHaveProperty("TOKEN_ENCRYPTION_KEY");
    expect(buildHarnessEnv(base)).not.toHaveProperty("MEMEX_DATA_DIR");
    const env = buildHarnessEnv(base, { dataDir: "C:/data/harness", tokenEncryptionKey: " key-from-the-keychain " });
    expect(env.MEMEX_DATA_DIR).toBe("C:/data/harness");
    expect(env.TOKEN_ENCRYPTION_KEY).toBe("key-from-the-keychain");
  });

  it("never passes the API key, and only ever sets the documented variables", () => {
    const env = buildHarnessEnv({ ...base, ollama: "http://127.0.0.1:11434", apiKey: "sk-secret" } as never, { extractModel: "m" });
    expect(JSON.stringify(env)).not.toContain("sk-secret");
    for (const key of Object.keys(env)) expect(HARNESS_ENV_KEYS).toContain(key);
  });

  it("names no machine of its own: with the profile's addresses removed nothing is left", () => {
    const text = JSON.stringify(buildHarnessEnv({ agentRuntime: "", mempalace: "" }, {}));
    expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
});

/** Every .py file of the harness except its tests, as one string. */
const harnessFiles = import.meta.glob(["../../runtime/agents/**/*.py", "!../../runtime/agents/**/tests/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const harnessSource = (): string => Object.values(harnessFiles).join("\n");

describe("the contract with the harness", () => {
  it("only promises variables the harness actually reads", () => {
    const source = harnessSource();
    const unread = HARNESS_ENV_KEYS.filter((key) => !new RegExp(`["']${key}["']`).test(source));
    expect(unread, `the app sets these but nothing in runtime/agents reads them: ${unread.join(", ")}`).toEqual([]);
  });
});

describe("decision-model judge", () => {
  it("passes the judge only when both its address and model are set", () => {
    const empty = { agentRuntime: "", mempalace: "" };
    expect(buildHarnessEnv(empty, { judgeUrl: "http://192.0.2.10:11434/v1/systemone/", judgeModel: " nimble " })).toMatchObject({
      MEMEX_JUDGE_URL: "http://192.0.2.10:11434/v1/systemone", MEMEX_JUDGE_MODEL: "nimble",
    });
    expect(buildHarnessEnv(empty, { judgeUrl: "http://192.0.2.10:11434/v1/systemone" })).not.toHaveProperty("MEMEX_JUDGE_URL");
    expect(buildHarnessEnv(empty, { judgeModel: "nimble" })).not.toHaveProperty("MEMEX_JUDGE_MODEL");
    expect(buildHarnessEnv(empty, { judgeUrl: "not a url", judgeModel: "nimble" })).toEqual({});
  });
});
