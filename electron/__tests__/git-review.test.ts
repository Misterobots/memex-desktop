import { describe, expect, it } from "vitest";
import { MAX_DIFF_BYTES, clipDiff, parseChanges, safeRelativePath } from "../git-review-pure";

describe("git review", () => {
  it("lists changes, including untracked files, renames and deletions", () => {
    const out = [" M src/a.ts", "A  src/new.ts", " D old.ts", "R  src/renamed.ts", "src/was.ts", "?? notes.txt", "UU clash.ts", ""].join("\0");
    expect(parseChanges(out)).toEqual([
      { path: "src/a.ts", status: "modified" },
      { path: "src/new.ts", status: "added" },
      { path: "old.ts", status: "deleted" },
      { path: "src/renamed.ts", status: "renamed" },
      { path: "notes.txt", status: "untracked" },
      { path: "clash.ts", status: "conflict" },
    ]);
    expect(parseChanges("")).toEqual([]);
  });

  it("only accepts paths inside the project", () => {
    expect(safeRelativePath("src/a.ts")).toBe("src/a.ts");
    expect(safeRelativePath("src\\a.ts")).toBe("src/a.ts");
    for (const bad of ["../secret", "a/../../b", "/etc/passwd", "C:/Windows", "-rf", "", "a\0b", 7, undefined]) {
      expect(safeRelativePath(bad)).toBeNull();
    }
  });

  it("clips very large diffs and says so", () => {
    expect(clipDiff("small")).toEqual({ diff: "small", truncated: false });
    const big = clipDiff("x".repeat(MAX_DIFF_BYTES + 10));
    expect(big.truncated).toBe(true);
    expect(big.diff.length).toBe(MAX_DIFF_BYTES);
  });
});
