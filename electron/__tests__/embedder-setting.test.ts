import { describe, expect, it } from "vitest";
import { buildHarnessEnv } from "../harness-env";
import { embedderEnvValue, normalizeEmbedder } from "../embedder-setting";

describe("embedder setting", () => {
  it("accepts the bundled embedder and a named Ollama model", () => {
    expect(normalizeEmbedder({ provider: "gemma" })).toEqual({ provider: "gemma" });
    expect(normalizeEmbedder({ provider: "ollama", model: " nomic-embed-text:latest " })).toEqual({ provider: "ollama", model: "nomic-embed-text:latest" });
    expect(normalizeEmbedder({ provider: "ollama", model: "library/bge-m3" })).toEqual({ provider: "ollama", model: "library/bge-m3" });
  });

  it("falls back to the bundled embedder for anything unusable", () => {
    for (const bad of [undefined, null, 3, {}, { provider: "ollama" }, { provider: "ollama", model: "" }, { provider: "ollama", model: "two words" },
      { provider: "ollama", model: "../../etc" }, { provider: "ollama", model: "a;rm" }, { provider: "openai", model: "ada" }, { provider: "ollama", model: 5 }]) {
      expect(normalizeEmbedder(bad)).toEqual({ provider: "gemma" });
    }
  });

  it("is passed to the harness only when it is not the default", () => {
    expect(embedderEnvValue(undefined)).toBeUndefined();
    expect(embedderEnvValue({ provider: "gemma" })).toBeUndefined();
    expect(embedderEnvValue({ provider: "ollama", model: "bge-m3" })).toBe("ollama:bge-m3");
    const profile = { agentRuntime: "", mempalace: "", ollama: "http://[::1]:11434" };
    expect(buildHarnessEnv(profile, { embedder: "ollama:bge-m3" }).MEMEX_EMBEDDER).toBe("ollama:bge-m3");
    expect("MEMEX_EMBEDDER" in buildHarnessEnv(profile, {})).toBe(false);
  });
});
