import { describe, expect, it } from "vitest";
import { NOT_A_REPO, parseLastCommit, parseStatus, summarize } from "../git-summary-pure";

const status = [
  "# branch.oid 3c643ffd3fe69be9c7e709b5dbd1b900af3d9f0c",
  "# branch.head ccr-a4a24fed-5k553t",
  "# branch.upstream origin/ccr-a4a24fed-5k553t",
  "# branch.ab +2 -1",
  "1 .M N... 100644 100644 100644 aaa bbb src/a.ts",
  "2 R. N... 100644 100644 100644 aaa bbb R100 src/b.ts\tsrc/c.ts",
  "? scratch.txt",
].join("\n");

describe("git summary", () => {
  it("reads branch, ahead/behind and the number of changed files", () => {
    expect(parseStatus(status)).toEqual({ branch: "ccr-a4a24fed-5k553t", ahead: 2, behind: 1, changed: 3 });
  });

  it("copes with no upstream and with a detached head", () => {
    expect(parseStatus("# branch.head main\n")).toEqual({ branch: "main", ahead: null, behind: null, changed: 0 });
    expect(parseStatus("# branch.head (detached)\n").branch).toBeNull();
  });

  it("reads the last commit", () => {
    expect(parseLastCommit("Fix the thing\x1f2 hours ago\n")).toEqual({ subject: "Fix the thing", when: "2 hours ago" });
    expect(parseLastCommit("")).toBeNull();
  });

  it("summarizes a repository", async () => {
    const out = await summarize(async (args) => args[0] === "status" ? status : "Add studio\x1f5 minutes ago");
    expect(out).toMatchObject({ isRepo: true, branch: "ccr-a4a24fed-5k553t", changed: 3, lastCommit: { subject: "Add studio" } });
  });

  it("is not a repo when git refuses, and still works before the first commit", async () => {
    expect(await summarize(async () => { throw new Error("fatal: not a git repository"); })).toEqual(NOT_A_REPO);
    const fresh = await summarize(async (args) => { if (args[0] === "log") throw new Error("no commits"); return "# branch.head main\n"; });
    expect(fresh).toMatchObject({ isRepo: true, branch: "main", lastCommit: null });
  });
});
