import { describe, expect, it } from "vitest";
import { parseRepoRef } from "../repoRef";

describe("parseRepoRef", () => {
  it("accepts owner/repo and repository URLs", () => {
    for (const input of ["anthropics/skills", "https://github.com/anthropics/skills", "github.com/anthropics/skills.git", " https://www.github.com/anthropics/skills/ "]) {
      expect(parseRepoRef(input)).toEqual({ ok: true, ref: { repo: "anthropics/skills", dir: "", hasDir: false } });
    }
  });

  it("reads a folder out of a tree or SKILL.md link", () => {
    expect(parseRepoRef("https://github.com/anthropics/skills/tree/main/skills/pdf")).toMatchObject({ ok: true, ref: { repo: "anthropics/skills", dir: "skills/pdf", hasDir: true } });
    expect(parseRepoRef("https://github.com/o/r/blob/main/a/b/SKILL.md")).toMatchObject({ ok: true, ref: { dir: "a/b" } });
  });

  it("refuses other hosts, odd schemes and traversal", () => {
    for (const bad of ["", "gitlab.com/o/r", "https://gitlab.com/o/r", "ftp://github.com/o/r", "justone", "o/r/extra", "https://github.com/o/r/tree/main/../x", "o/r r", "https://github.com.evil.com/o/r"]) {
      expect(parseRepoRef(bad).ok, bad).toBe(false);
    }
  });
});
