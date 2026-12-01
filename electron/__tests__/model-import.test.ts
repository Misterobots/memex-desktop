import { describe, expect, it, vi } from "vitest";
import { importOllamaModel, parseModelfile, pullOllamaModel, suggestModelName, type ImportDeps } from "../model-import";

const ndjson = (...events: object[]) =>
  new Response(events.map((e) => JSON.stringify(e)).join("\n") + "\n", { status: 200 });

describe("parseModelfile", () => {
  it("reads FROM a path, parameters, and multi-line values", () => {
    const parsed = parseModelfile(
      ['FROM ./weights/m.gguf', 'PARAMETER temperature 0.7', 'PARAMETER stop "<end>"', 'PARAMETER stop other',
        'SYSTEM """', 'be brief', '"""', 'ADAPTER x.bin'].join("\n"),
      "C:/models",
    );
    expect(parsed.fromPath).toBe("C:/models/weights/m.gguf");
    expect(parsed.parameters).toEqual({ temperature: 0.7, stop: ["<end>", "other"] });
    expect(parsed.system).toBe("be brief");
    expect(parsed.unsupported).toEqual(["ADAPTER"]);
  });

  it("treats a bare name as a model, not a file", () => {
    expect(parseModelfile("FROM llama3:8b", "/x").from).toBe("llama3:8b");
  });
});

describe("pullOllamaModel", () => {
  it("reports progress and surfaces a streamed error", async () => {
    const seen: number[] = [];
    await pullOllamaModel("http://h", "a:1", async () => ndjson({ status: "pulling", completed: 5, total: 10 }, { status: "success" }), (p) => { if (p.completed) seen.push(p.completed); });
    expect(seen).toEqual([5]);
    await expect(pullOllamaModel("http://h", "a:1", async () => ndjson({ error: "not found" }))).rejects.toThrow("not found");
  });

  it("says where and why when Ollama cannot be reached, not just 'fetch failed'", async () => {
    const refused = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), { code: "ECONNREFUSED" }) }); };
    const error = await pullOllamaModel("http://127.0.0.1:11434", "a:1", refused).catch((e: Error) => e);
    expect((error as Error).message).toContain("http://127.0.0.1:11434");
    expect((error as Error).message).toContain("not running");
    expect((error as Error).message).not.toBe("fetch failed");
  });

  it("rejects an unsafe name before any request", async () => {
    const fetchFn = vi.fn();
    await expect(pullOllamaModel("http://h", "a b;rm", fetchFn)).rejects.toThrow("Invalid model name");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("importOllamaModel", () => {
  const deps = (fetchFn: ImportDeps["fetchFn"], text = ""): ImportDeps => ({
    fetchFn, readText: () => text, dirname: () => "/d", exists: () => true,
    hashFile: async () => "abc", openBody: () => "body",
  });

  it("uploads a GGUF blob then creates the model from it", async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.method === "HEAD") return new Response(null, { status: 404 });
      if (url.endsWith("/api/create")) return ndjson({ status: "success" });
      return new Response(null, { status: 201 });
    });
    await importOllamaModel({ baseUrl: "http://h", name: "m", path: "/d/m.gguf" }, deps(fetchFn));
    expect(calls).toEqual(["HEAD http://h/api/blobs/sha256:abc", "POST http://h/api/blobs/sha256:abc", "POST http://h/api/create"]);
    const create = JSON.parse(fetchFn.mock.calls[2][1]!.body as string);
    expect(create.files).toEqual({ "m.gguf": "sha256:abc" });
  });

  it("skips the upload when the engine already has the blob, and reports dropped directives", async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "HEAD" ? new Response(null, { status: 200 }) : ndjson({ status: "success" }));
    const out = await importOllamaModel({ baseUrl: "http://h", name: "m", path: "/d/Modelfile" }, deps(fetchFn, "FROM ./m.gguf\nLICENSE x"));
    expect(out.unsupported).toEqual(["LICENSE"]);
    expect(fetchFn.mock.calls.some(([url, i]) => i?.method === "POST" && url.includes("/api/blobs/"))).toBe(false);
  });
});

describe("suggestModelName", () => {
  it("derives a tag-safe name", () => {
    expect(suggestModelName("C:\\x\\Qwen3-8B Q4_K_M.gguf")).toBe("qwen3-8b-q4_k_m");
    expect(suggestModelName("/x/Modelfile")).toBe("");
  });
});
