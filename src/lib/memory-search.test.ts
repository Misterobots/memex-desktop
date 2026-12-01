import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), base: "http://mp.local" }));
vi.mock("./api-fetch", () => ({ apiFetch: h.apiFetch }));
vi.mock("./runtime-urls", () => ({ getMempalace: () => h.base }));

import { consumePendingMemoryQuery, requestMemoryQuery, searchMemories } from "./memory-search";

afterEach(() => { h.apiFetch.mockReset(); h.base = "http://mp.local"; });

describe("searchMemories", () => {
  it("posts to the search endpoint and maps rows from either response shape", async () => {
    h.apiFetch.mockResolvedValue({ ok: true, json: async () => ({ results: [{ id: 7, content: "alpha", memory_type: "semantic" }, { nope: 1 }] }) });
    const hits = await searchMemories(" alpha ", 3);
    expect(h.apiFetch).toHaveBeenCalledWith("http://mp.local/v1/memories/search", expect.objectContaining({ method: "POST", body: JSON.stringify({ query: "alpha", limit: 3 }) }));
    expect(hits).toEqual([{ id: "7", content: "alpha", memoryType: "semantic" }]);
  });

  it("returns [] for blank queries, no service, bad responses, and failures", async () => {
    expect(await searchMemories("  ")).toEqual([]);
    h.base = "";
    expect(await searchMemories("x")).toEqual([]);
    h.base = "http://mp.local";
    h.apiFetch.mockResolvedValueOnce({ ok: false, json: async () => [] });
    expect(await searchMemories("x")).toEqual([]);
    h.apiFetch.mockRejectedValueOnce(new Error("down"));
    expect(await searchMemories("x")).toEqual([]);
    expect(h.apiFetch).toHaveBeenCalledTimes(2);
  });

  it("parks a palette pick for the Memory view, once", () => {
    requestMemoryQuery("budget");
    expect(consumePendingMemoryQuery()).toBe("budget");
    expect(consumePendingMemoryQuery()).toBeNull();
  });
});
