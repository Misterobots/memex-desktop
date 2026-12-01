import { describe, expect, it } from "vitest";
import { JARGON, jargonText, type JargonTerm } from "./jargon";

describe("jargon explainers", () => {
  it("covers the five terms, each as exactly one sentence", () => {
    const terms = Object.keys(JARGON).sort();
    expect(terms).toEqual(["decomp", "gpuLanes", "loadout", "mempalace", "pioneers"]);
    for (const term of terms as JargonTerm[]) {
      const text = jargonText(term);
      expect(text.length).toBeGreaterThan(30);
      expect(text.match(/[.!?](\s|$)/g)?.length).toBe(1);
    }
  });
});
