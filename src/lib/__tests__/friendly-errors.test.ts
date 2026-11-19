import { describe, expect, it } from "vitest";
import { friendlyError, friendlyErrorText } from "../friendly-errors";

describe("friendlyError", () => {
  it.each([
    ["Error: Failed to fetch", "unreachable"],
    ["connect ECONNREFUSED 127.0.0.1:8080", "unreachable"],
    ["fetch failed", "unreachable"],
    ["Ollama request failed: connect ECONNREFUSED 127.0.0.1:11434", "ollama-unreachable"],
    ["model 'qwen3:14b' not found, try pulling it first", "model-not-found"],
    ["Request timed out after 120s", "timeout"],
    ["HTTP 504 Gateway Timeout", "timeout"],
    ["getaddrinfo ENOTFOUND example.invalid", "dns"],
    ["401 Unauthorized", "auth"],
    ["HTTP 429 Too Many Requests", "rate-limit"],
    ["HTTP 413 payload too large", "too-large"],
    ["HTTP 404", "not-found"],
    ["HTTP 503 Service Unavailable", "server"],
  ])("maps %s to %s", (raw, kind) => {
    expect(friendlyError(raw).kind).toBe(kind);
  });

  it("keeps the raw text as detail, without the Error: prefix", () => {
    const f = friendlyError("Error: Failed to fetch");
    expect(f.detail).toBe("Failed to fetch");
    expect(f.message).not.toMatch(/fetch/i);
    expect(f.action).toBeTruthy();
  });

  it("passes short unknown messages through and generalises long or multi-line ones", () => {
    expect(friendlyError("Disk is full").message).toBe("Disk is full");
    const long = friendlyError("Traceback (most recent call last):\n  File x");
    expect(long.kind).toBe("unknown");
    expect(long.message).toBe("Something went wrong while running this request.");
    expect(long.detail).toContain("Traceback");
  });

  it("handles empty input and joins message and action as text", () => {
    expect(friendlyError(undefined).detail).toBe("");
    expect(friendlyErrorText("429")).toMatch(/limiting requests.*Wait a moment/);
  });
});
