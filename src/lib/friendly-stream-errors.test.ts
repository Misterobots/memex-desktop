import { describe, expect, it } from "vitest";
import { friendlyErrorWithDetail, knownFriendlyError, withFriendly } from "./friendly-errors";

describe("friendly helpers for stream surfacing", () => {
  it("withFriendly keeps the raw message and attaches the plain reading", () => {
    const err = withFriendly(new Error("Failed to fetch"));
    expect(err.message).toBe("Failed to fetch");
    expect(err.friendly.kind).toBe("unreachable");
    expect(err.friendly.message).toContain("couldn't reach its runtime");
  });

  it("knownFriendlyError is null for unrecognised text so it can be kept as written", () => {
    expect(knownFriendlyError("the flux capacitor tripped")).toBeNull();
    expect(knownFriendlyError("agent_runtime returned 429")?.kind).toBe("rate-limit");
  });

  it("friendlyErrorWithDetail leads with plain words and keeps the original; unknown text passes through", () => {
    const text = friendlyErrorWithDetail("Error: connection refused");
    expect(text).toContain("couldn't reach");
    expect(text).toContain("(Details: connection refused)");
    expect(friendlyErrorWithDetail("Error: the flux capacitor tripped")).toBe("the flux capacitor tripped");
  });
});
