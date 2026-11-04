import { describe, expect, it } from "vitest";
import { routeRuntimeRequestUrl } from "../runtime-request-routing";

describe("routeRuntimeRequestUrl", () => {
  const saved = "http://[::1]:8008";
  const managed = "http://127.0.0.1:50217";

  it("rebases an approved saved runtime URL and preserves its path and query", () => {
    expect(routeRuntimeRequestUrl(`${saved}/v1/chat/completions?stream=true`, [managed], [
      { savedBase: saved, effectiveBase: managed },
    ])).toBe(`${managed}/v1/chat/completions?stream=true`);
  });

  it("leaves a URL already on the effective runtime unchanged", () => {
    expect(routeRuntimeRequestUrl(`${managed}/health`, [managed], [
      { savedBase: saved, effectiveBase: managed },
    ])).toBe(`${managed}/health`);
  });

  it("respects configured base paths and preserves the suffix", () => {
    expect(routeRuntimeRequestUrl("http://localhost:8008/api/v1/run?x=1", ["http://127.0.0.1:50217/root"], [
      { savedBase: "http://localhost:8008/api", effectiveBase: "http://127.0.0.1:50217/root" },
    ])).toBe("http://127.0.0.1:50217/root/v1/run?x=1");
  });

  it("rejects unrelated destinations and prefix lookalikes", () => {
    expect(routeRuntimeRequestUrl("http://[::1]:80080/v1/chat", [managed], [
      { savedBase: saved, effectiveBase: managed },
    ])).toBeNull();
    expect(routeRuntimeRequestUrl("https://example.com/v1/chat", [managed], [
      { savedBase: saved, effectiveBase: managed },
    ])).toBeNull();
  });

  it("does not silently remap a saved endpoint without an explicit managed mapping", () => {
    expect(routeRuntimeRequestUrl(`${saved}/v1/chat`, [managed])).toBeNull();
  });
});
