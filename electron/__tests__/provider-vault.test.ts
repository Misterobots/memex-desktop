import { describe, expect, it } from "vitest";

import { IMPORT_SOURCES, ProviderVault, codexConfiguredModel, detectTool, importModels, importSource, keyIssuer, parseImportedModels, perMillion, readUsage, syncVaultToRuntime } from "../provider-vault";

const json = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) }) as never;

const cipher = (available = true) => ({
  isAvailable: () => available,
  encrypt: (s: string) => `enc:${Buffer.from(s).toString("base64")}`,
  decrypt: (s: string) => Buffer.from(s.slice(4), "base64").toString(),
});
const memory = () => {
  let text: string | null = null;
  return { read: () => text, write: (t: string) => { text = t; }, dump: () => text };
};

describe("parseImportedModels", () => {
  it("reads OpenAI-style data[] with context and display names", () => {
    const rows = parseImportedModels("openrouter", { data: [{ id: "a/b", name: "AB", context_length: 8000 }, { id: "a/b" }, { nope: 1 }] });
    expect(rows).toEqual([{ id: "a/b", label: "AB", context: 8000 }]);
  });
  it("reads Google models[], strips the prefix and skips non-generative models", () => {
    const rows = parseImportedModels("google", { models: [
      { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", inputTokenLimit: 1048576, supportedGenerationMethods: ["generateContent"] },
      { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
    ] });
    expect(rows.map((r) => r.id)).toEqual(["gemini-2.5-pro"]);
  });
  it("yields nothing for an unrecognised payload", () => {
    expect(parseImportedModels("openai", "html")).toEqual([]);
  });
});

describe("importModels", () => {
  it("sends each provider's own auth scheme to its own host", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: new Headers(init?.headers) });
      return json({ data: [{ id: "m" }] });
    }) as never;
    await importModels(importSource("anthropic")!, "k1", undefined, fetchFn);
    await importModels(importSource("openai")!, "k2", undefined, fetchFn);
    expect(seen[0].url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/models/);
    expect(seen[0].headers.get("x-api-key")).toBe("k1");
    expect(seen[1].headers.get("authorization")).toBe("Bearer k2");
  });
  it("names a rejected key and never echoes it", async () => {
    const r = await importModels(importSource("nvidia")!, "SECRET", undefined, (async () => json({}, 401)) as never);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/rejected the key/);
    expect(r.detail).not.toContain("SECRET");
  });
  it("requires a valid endpoint for custom sources", async () => {
    const r = await importModels(importSource("custom")!, "k", "not a url", (async () => json({})) as never);
    expect(r.ok).toBe(false);
  });
  it("imports PocketPal's OpenAI-compatible model list with bearer auth", async () => {
    let seenUrl = "";
    let seenAuthorization: string | null = null;
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seenUrl = url;
      seenAuthorization = new Headers(init?.headers).get("authorization");
      return json({
        object: "list",
        data: [
          {
            id: "qwen3.5-4b",
            object: "model",
            created: 1_700_000_000,
            owned_by: "pocketpal",
          },
        ],
      });
    }) as never;
    const result = await importModels(
      importSource("custom")!,
      "pocketpal-key",
      "http://192.168.2.55:8080/v1",
      fetchFn,
    );
    expect(seenUrl).toBe("http://192.168.2.55:8080/v1/models");
    expect(seenAuthorization).toBe("Bearer pocketpal-key");
    expect(result).toMatchObject({
      ok: true,
      models: [{id: "qwen3.5-4b", label: "qwen3.5-4b"}],
    });
  });
});

describe("ProviderVault", () => {
  const models = [{ id: "m1", label: "M1", context: 1 }, { id: "m2", label: "M2", context: 1 }];

  it("encrypts at rest, never lists the key, and refuses to save without a cipher", () => {
    const file = memory();
    const vault = new ProviderVault(file, cipher());
    expect(vault.put(importSource("openrouter")!, "SECRET", models).ok).toBe(true);
    expect(file.dump()).not.toContain("SECRET");
    expect(JSON.stringify(vault.list())).not.toContain("enc:");
    expect(vault.keyFor("openrouter")).toBe("SECRET");
    expect(new ProviderVault(memory(), cipher(false)).put(importSource("openrouter")!, "k", models).ok).toBe(false);
  });

  it("keeps a selection across re-import, minus models the provider dropped", () => {
    const vault = new ProviderVault(memory(), cipher());
    const src = importSource("openrouter")!;
    vault.put(src, "k", models);
    vault.select("openrouter", ["m1", "m2", "ghost"]);
    expect(vault.list()[0].selected).toEqual(["m1", "m2"]);
    vault.put(src, "k", [models[0]]);
    expect(vault.list()[0].selected).toEqual(["m1"]);
  });

  it("removes a provider", () => {
    const vault = new ProviderVault(memory(), cipher());
    vault.put(importSource("openai")!, "k", models);
    expect(vault.remove("openai")).toBe(true);
    expect(vault.list()).toEqual([]);
  });
});

describe("syncVaultToRuntime", () => {
  it("sends catalogue providers bare, others with their endpoint, and survives a down runtime", async () => {
    const vault = new ProviderVault(memory(), cipher());
    vault.put(importSource("nvidia")!, "NK", [{ id: "x", label: "x", context: 1 }]);
    vault.select("nvidia", ["x"]);
    vault.put(importSource("openai")!, "OK", [{ id: "y", label: "y", context: 1 }]);
    vault.put(importSource("custom")!, "CK", [{ id: "z", label: "z", context: 1 }], "https://api.together.xyz/v1/");
    const bodies: Record<string, unknown>[] = [];
    const ok = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/provider-keys/connect")) bodies.push(JSON.parse(String(init?.body)));
      return json({ selected: ["x"] });
    }) as never;
    const rows = await syncVaultToRuntime(vault, "http://[::1]:8008", "desktop", ok);
    expect(rows.every((r) => r.ok)).toBe(true);
    const sent = Object.fromEntries(bodies.map((b) => [b.provider, b]));
    expect(sent.nvidia).not.toHaveProperty("adapter");
    // The runtime cannot speak /responses yet, so OpenAI goes over Chat Completions.
    expect(sent.openai).toMatchObject({ adapter: "chat_completions", base_url: "https://api.openai.com/v1" });
    expect(sent.custom).toMatchObject({ adapter: "chat_completions", base_url: "https://api.together.xyz/v1" });
    const down = await syncVaultToRuntime(vault, "http://[::1]:8008", "desktop", (async () => { throw new Error("ECONNREFUSED"); }) as never);
    expect(down.find((r) => r.id === "nvidia")?.ok).toBe(false);
    expect(vault.list()).toHaveLength(3);
  });

  it("lists every documented source", () => {
    expect(IMPORT_SOURCES.map((s) => s.id)).toEqual(["openrouter", "nvidia", "openai", "anthropic", "google", "custom", "claude-code", "codex"]);
  });
});

describe("tool sources", () => {
  const probe = (version: string | null, toml: string | null = null) => ({ version: async () => version, readCodexConfig: () => toml });
  it("adapts each protocol explicitly", () => {
    const by = Object.fromEntries(IMPORT_SOURCES.map((s) => [s.id, s.adapter]));
    expect(by).toMatchObject({ openrouter: "chat_completions", custom: "chat_completions", openai: "responses", anthropic: "anthropic_messages", "claude-code": "cli", codex: "cli" });
  });
  it("reads Codex's configured model from the top level only", () => {
    expect(codexConfiguredModel('model = "gpt-x"\n[profiles.a]\nmodel = "other"')).toBe("gpt-x");
    expect(codexConfiguredModel('[profiles.a]\nmodel = "other"')).toBeNull();
  });
  it("detects an installed tool, stores no key, and reports a missing one", async () => {
    const found = await detectTool(importSource("claude-code")!, probe("2.1.0 (Claude Code)"));
    expect(found.ok && found.models.map((m) => m.id)).toContain("sonnet");
    expect((await detectTool(importSource("codex")!, probe(null))).ok).toBe(false);
    const vault = new ProviderVault(memory(), cipher(false)); // no keychain needed for a tool
    expect(vault.put(importSource("claude-code")!, "", found.models).ok).toBe(true);
    expect(vault.list()[0]).toMatchObject({ kind: "tool", adapter: "cli" });
    expect(vault.keyFor("claude-code")).toBeNull();
    const rows = await syncVaultToRuntime(vault, "http://[::1]:8008", "d", (async () => { throw new Error("x"); }) as never);
    expect(rows[0].ok).toBe(true);
  });
});

describe("unreadable keys", () => {
  it("flags a key the OS can no longer decrypt, keeps the selection, and says so on sync", async () => {
    let broken = false;
    const c = { ...cipher(), decrypt: (s: string) => { if (broken) throw new Error("bad"); return cipher().decrypt(s); } };
    const vault = new ProviderVault(memory(), c);
    vault.put(importSource("openrouter")!, "k", [{ id: "m", label: "m", context: 1 }]);
    vault.select("openrouter", ["m"]);
    expect(vault.list()[0].keyReadable).toBe(true);
    broken = true; // the encryption key behind this app's data changed
    expect(vault.list()[0]).toMatchObject({ keyReadable: false, selected: ["m"] });
    const rows = await syncVaultToRuntime(vault, "http://[::1]:8008", "d", (async () => json({})) as never);
    expect(rows[0].detail).toMatch(/paste it again/);
    broken = false;
    vault.put(importSource("openrouter")!, "k2", [{ id: "m", label: "m", context: 1 }]);
    expect(vault.list()[0]).toMatchObject({ keyReadable: true, selected: ["m"] });
  });
});

describe("key checks on import", () => {
  const catalogue = { data: [{ id: "a/b", name: "B", context_length: 8 }] };

  it("names the issuer of a key pasted under the wrong provider, and sends it nowhere", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => { calls.push(url); return json(catalogue); }) as never;
    const r = await importModels(importSource("openrouter")!, "sk-proj-abc", undefined, fetchFn);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("OpenAI key");
    expect(calls).toEqual([]);
  });

  it("checks an OpenRouter key against an endpoint that needs it, since its catalogue is public", async () => {
    const fetchFn = (async (url: string) => (url.endsWith("/key") ? json({}, 401) : json(catalogue))) as never;
    const r = await importModels(importSource("openrouter")!, "sk-or-v1-bad", undefined, fetchFn);
    expect(r).toMatchObject({ ok: false, detail: "OpenRouter rejected the key (401)." });
  });

  it("imports when the key checks out", async () => {
    const fetchFn = (async () => json(catalogue)) as never;
    const r = await importModels(importSource("openrouter")!, "sk-or-v1-good", undefined, fetchFn);
    expect(r.ok).toBe(true);
  });

  it("does not judge custom endpoints or unrecognised shapes by prefix", async () => {
    expect(keyIssuer("sk-ant-x")).toBe("anthropic");
    expect(keyIssuer("nvapi-x")).toBe("nvidia");
    expect(keyIssuer("gsk_x")).toBeNull();
    const fetchFn = (async () => json(catalogue)) as never;
    expect((await importModels(importSource("custom")!, "sk-proj-x", "https://example.test/v1", fetchFn)).ok).toBe(true);
  });
});

describe("rates and usage", () => {
  it("keeps published per-token prices as USD per million, and drops unreadable ones", () => {
    const rows = parseImportedModels("openrouter", { data: [
      { id: "a/x", name: "X", pricing: { prompt: "0.0000002", completion: "0.0000008" } },
      { id: "a/y", name: "Y", pricing: { prompt: "-1", completion: "-1" } },
      { id: "a/z", name: "Z" },
    ] });
    expect(rows[0].pricing).toEqual({ inputPerM: 0.2, outputPerM: 0.8 });
    expect(rows[1].pricing).toBeUndefined();
    expect(rows[2].pricing).toBeUndefined();
    expect(perMillion({ prompt: "0", completion: "0" })).toEqual({ inputPerM: 0, outputPerM: 0 });
  });

  it("uses the account credit balance even when the key has its own limit", async () => {
    const fetchFn = (async (url: string) => url.endsWith("/key")
      ? json({ data: { usage: 2.5, limit: 10 } })
      : json({ data: { total_credits: 50, total_usage: 12 } })) as never;
    expect(await readUsage(importSource("openrouter")!, "sk-or-v1-k", fetchFn)).toMatchObject({ used: 12, limit: 50, detail: "Account credits used" });
  });

  it("falls back to the key's limit when account credits are unavailable", async () => {
    const fetchFn = (async (url: string) => url.endsWith("/key") ? json({ data: { usage: 2.5, limit: 10 } }) : json({}, 500)) as never;
    expect(await readUsage(importSource("openrouter")!, "sk-or-v1-k", fetchFn)).toMatchObject({ supported: true, used: 2.5, limit: 10 });
  });

  it("falls back to account credits when the key has no limit", async () => {
    const fetchFn = (async (url: string) => url.endsWith("/key")
      ? json({ data: { usage: 1, limit: null } })
      : json({ data: { total_credits: 20, total_usage: 6 } })) as never;
    expect(await readUsage(importSource("openrouter")!, "sk-or-v1-k", fetchFn)).toMatchObject({ used: 6, limit: 20, detail: "Account credits used" });
  });

  it("says plainly when a provider reports no usage to an ordinary key, without calling it", async () => {
    let called = false;
    const fetchFn = (async () => { called = true; return json({}); }) as never;
    const u = await readUsage(importSource("openai")!, "sk-proj-x", fetchFn);
    expect(u.supported).toBe(false);
    expect(u.detail).toContain("admin");
    expect(called).toBe(false);
  });
});
