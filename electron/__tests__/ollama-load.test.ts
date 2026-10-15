import { describe, expect, it, vi } from "vitest";
import { explain, loadModelOnHost } from "../ollama-load";

const reply = (ok: boolean, status = ok ? 200 : 500, text = "") => ({ ok, status, json: async () => ({}), text: async () => text });
const timeouts = { probeMs: 50, loadMs: 500 };

describe("loading a model onto the host that has it", () => {
  it("uses only the named host, and refuses an address the app does not know", async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(true));
    const known = ["http://[::1]:11434", "http://192.168.2.107:11434"];
    const ok = await loadModelOnHost("ollama/qwen3:14b", known, "http://192.168.2.107:11434/", fetcher, timeouts);
    expect(ok).toMatchObject({ ok: true, host: "http://192.168.2.107:11434" });
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith("http://192.168.2.107:11434"))).toBe(true);
    expect(JSON.parse(fetcher.mock.calls.find(([url]) => String(url).endsWith("/api/generate"))![1].body).model).toBe("qwen3:14b");

    const refused = await loadModelOnHost("qwen3:14b", known, "http://evil.example:11434", fetcher, timeouts);
    expect(refused.ok).toBe(false);
    expect(refused.attempts).toEqual([]);
  });

  it("skips a machine that is off quickly and loads on the next one", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith("http://down")) throw new Error("timeout");
      return reply(true);
    });
    const result = await loadModelOnHost("qwen3:14b", ["http://down:11434", "http://[::1]:11434"], undefined, fetcher, timeouts);
    expect(result.ok).toBe(true);
    expect(result.attempts.map((a) => a.outcome)).toEqual(["unreachable", "loaded"]);
    // The unreachable host was only probed, never asked to generate.
    expect(fetcher.mock.calls.filter(([u]) => u.startsWith("http://down")).map(([u]) => u.split("/").pop())).toEqual(["tags"]);
  });

  it("says why a load failed", async () => {
    const missing = await loadModelOnHost("nope:1b", ["http://[::1]:11434"], undefined,
      vi.fn(async (url: string) => url.endsWith("/api/tags") ? reply(true) : reply(false, 404, "model not found")), timeouts);
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("not installed");

    const broken = await loadModelOnHost("big:70b", ["http://[::1]:11434"], undefined,
      vi.fn(async (url: string) => url.endsWith("/api/tags") ? reply(true) : reply(false, 500, "model requires more system memory")), timeouts);
    expect(broken.error).toContain("model requires more system memory");

    const none = await loadModelOnHost("x", ["http://[::1]:11434"], undefined, vi.fn().mockRejectedValue(new Error("refused")), timeouts);
    expect(none.error).toContain("Could not reach Ollama");
    expect(explain("x", [])).toContain("No Ollama host");
  });
});
