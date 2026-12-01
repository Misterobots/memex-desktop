import { describe, expect, it } from "vitest";
import { coordinatorNextAction } from "./GauntletHandoffCard";

describe("Gauntlet coordinator status messaging", () => {
  it("preserves the runtime's concrete critic failure instead of inventing a project question", () => {
    expect(coordinatorNextAction(
      "needs_input",
      "Gauntlet repair pass did not meet the quality bar.",
      "old next action",
    )).toBe("Gauntlet repair pass did not meet the quality bar.");
  });

  it("uses an honest generic prompt only when the runtime has no reason", () => {
    expect(coordinatorNextAction("needs_input", undefined, "old next action"))
      .toContain("waiting for input");
  });

  it("preserves the dedicated restart recovery guidance", () => {
    expect(coordinatorNextAction("needs_input", "Runtime restarted", "old next action"))
      .toContain("runtime restarted");
  });
});
