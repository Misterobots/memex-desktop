/** docs/wiki stays consistent: every sidebar page exists, every page is listed, every .md link resolves. */
import { describe, expect, it } from "vitest";
import { searchWiki, WIKI_PAGES, WIKI_SECTIONS, wikiLinkTarget } from "../wiki";

const listed = WIKI_SECTIONS.flatMap((s) => s.pages.map((p) => p.slug));

describe("docs/wiki", () => {
  it("lists every page exactly once, and every listed page exists", () => {
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(Object.keys(WIKI_PAGES).sort());
  });

  it("starts every page with one H1", () => {
    for (const [slug, text] of Object.entries(WIKI_PAGES)) {
      expect(text.startsWith("# "), slug).toBe(true);
      expect(text.split("\n").filter((l) => /^# /.test(l)).length, slug).toBe(1);
    }
  });

  it("has no broken links between pages", () => {
    for (const [slug, text] of Object.entries(WIKI_PAGES)) {
      const prose = text.replace(/```[\s\S]*?```/g, "");
      for (const m of prose.matchAll(/\]\(([^)\s]+\.md(?:#[\w-]*)?)\)/g)) {
        expect(wikiLinkTarget(m[1]), `${slug} -> ${m[1]}`).not.toBeNull();
      }
    }
  });

  it("resolves only internal page links", () => {
    expect(wikiLinkTarget("teams.md#edges")).toEqual({ slug: "teams", hash: "#edges" });
    expect(wikiLinkTarget("./workflows.md")).toEqual({ slug: "workflows", hash: "" });
    expect(wikiLinkTarget("https://example.com/teams.md")).toBeNull();
    expect(wikiLinkTarget("nope.md")).toBeNull();
  });

  it("searches titles before text", () => {
    expect(searchWiki("workflows")[0]?.slug).toBe("workflows");
    expect(searchWiki("max_visits").map((p) => p.slug)).toContain("workflows");
  });
});
