// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../api-fetch", () => ({ apiFetch: vi.fn() }));
vi.mock("../runtime-urls", () => ({ getAgentRuntime: () => "http://rt" }));

import { apiFetch } from "../api-fetch";
import { loadMidRunAction, saveMidRunAction, sendSteer } from "../dev-steer-api";

afterEach(() => { vi.mocked(apiFetch).mockReset(); localStorage.clear(); });

describe("mid-run steering", () => {
  it("defaults to steer and remembers the choice", () => {
    expect(loadMidRunAction()).toBe("steer");
    saveMidRunAction("interrupt");
    expect(loadMidRunAction()).toBe("interrupt");
  });

  it("posts the message to the running session and reports whether it was taken", async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ accepted: true })));
    expect(await sendSteer("s-1", "only touch src/")).toBe(true);
    const [url, init] = vi.mocked(apiFetch).mock.calls[0];
    expect(url).toBe("http://rt/api/v1/dev/steer");
    expect(JSON.parse(String(init?.body))).toEqual({ session_id: "s-1", message: "only touch src/" });
  });

  it("is false when no run took it or the runtime is unreachable", async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ accepted: false })));
    expect(await sendSteer("s-1", "x")).toBe(false);
    vi.mocked(apiFetch).mockRejectedValue(new Error("down"));
    expect(await sendSteer("s-1", "x")).toBe(false);
  });
});
