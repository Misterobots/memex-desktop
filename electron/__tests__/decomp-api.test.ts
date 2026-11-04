import { describe, expect, it, vi } from "vitest";
import { configureDecompMemexModel, decompLoginCommand } from "../decomp";
vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

const url = "http://127.0.0.1:6464/?k=privateSession123";
const route = { model: "qwen3-coder:30b", engineKind: "ollama" as const, engineId: "coding", baseUrl: "http://192.168.1.10:11434/" };
const start = async () => ({ status: "ready" as const, url });

describe("Decomp built-in model API contract", () => {
  it("authenticates, reads nested state, and updates only the managed endpoint", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      calls.push({ url: input, init });
      if (input === url) return new Response("", { status: 303, headers: { location: "/", "set-cookie": "decomp_live=privateSession123; HttpOnly; Path=/" } });
      expect(new Headers(init?.headers).get("Cookie")).toBe("decomp_live=privateSession123");
      if (input.endsWith("/api/state")) return Response.json({ settings: { endpoints: [
        { id: "e1", name: "Other endpoint", model: "other" },
        { id: "e2", name: "Memex Desktop", model: "old" },
      ] } });
      if (input.endsWith("/api/settings") && init?.method === "POST") return Response.json({});
      return new Response("method not allowed", { status: 405 });
    });
    const result = await configureDecompMemexModel(route, fetcher as typeof fetch, start, async () => {});
    expect(result.status).toBe("ok");
    expect(calls.map((c) => c.url)).toEqual([url, "http://127.0.0.1:6464/api/state", "http://127.0.0.1:6464/api/settings"]);
    const saved = JSON.parse(calls[2]!.init!.body as string);
    expect(saved).toEqual({ endpoint: { id: "e2", name: "Memex Desktop", model: route.model, provider: "ollama", base_url: "http://192.168.1.10:11434/v1", max_sessions: 1, clear_key: true } });
    expect(result.output).not.toContain("privateSession");
  });

  it("adds a llama.cpp endpoint without duplicating /v1 or changing other endpoints", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response("", { headers: { "set-cookie": "decomp_live=privateSession123" } }))
      .mockResolvedValueOnce(Response.json({ settings: { endpoints: [{ id: "e1", name: "Unrelated" }] } }))
      .mockResolvedValueOnce(Response.json({}));
    expect((await configureDecompMemexModel({ ...route, engineKind: "llama.cpp", baseUrl: "http://localhost:8080/v1/" }, fetcher, start, async () => {})).status).toBe("ok");
    const saved = JSON.parse(fetcher.mock.calls[2]![1].body).endpoint;
    expect(saved).toMatchObject({ provider: "llamacpp", base_url: "http://localhost:8080/v1" });
    expect(saved).not.toHaveProperty("id");
  });

  it("never writes after an authentication failure and returns no session URL", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
    const result = await configureDecompMemexModel(route, fetcher, start, async () => {});
    expect(result.status).toBe("error");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.output).not.toContain("privateSession");
  });

  it("stops before writing if Decomp cannot reach the assigned engine", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 303, headers: { location: "/", "set-cookie": "decomp_live=privateSession123" } }));
    const result = await configureDecompMemexModel(route, fetcher, start, async () => { throw new Error("Engine cannot be reached from WSL"); });
    expect(result.status).toBe("error");
    expect(result.output).toContain("cannot be reached");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves the missing-install outcome for actionable UI recovery", async () => {
    const fetcher = vi.fn();
    expect((await configureDecompMemexModel(route, fetcher, async () => ({ status: "missing", canSetup: true }))).status).toBe("missing");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses a non-loopback app URL before sending a cookie", async () => {
    const fetcher = vi.fn();
    expect((await configureDecompMemexModel(route, fetcher, async () => ({ status: "ready", url: "https://example.com/?k=privateSession123" }))).status).toBe("error");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Decomp account environment", () => {
  it.each(["claude", "codex", "antigravity"] as const)("launches %s sign-in inside the Decomp WSL distro", (kind) => {
    expect(decompLoginCommand(kind, "win32")).toMatch(/^wsl.exe -d decomp-wtf --cd ~ --exec \/bin\/bash -lc /);
  });
  it("rejects a provider supplied as a shell command", () => {
    expect(() => decompLoginCommand("codex; echo unsafe" as never, "win32")).toThrow();
  });
});
