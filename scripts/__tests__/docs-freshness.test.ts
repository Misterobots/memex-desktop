/** Plan K4: the docs freshness header and check. */
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { checkDoc, parseHeader, referencedPaths, specDocs } from "../docs-freshness.mjs";
import { readFileSync } from "node:fs";

const ROOT = resolve(__dirname, "..", "..");
const DOC = resolve(ROOT, "docs/specs/EXAMPLE.md");
const exists = (p: string) => /runtime[\\/]agents[\\/](work_items[\\/]store\.py|specs)$|electron[\\/]cli-bridge\.ts$/.test(p);

describe("docs freshness (K4)", () => {
  it("reads the header", () => {
    expect(parseHeader("# T\n\n> Last validated against code: `1c6f5bcc` (2026-11-20)\n")).toEqual({ sha: "1c6f5bcc", date: "2026-11-20" });
    expect(parseHeader("# T\n\n> Last validated against code: not yet\n")).toEqual({ sha: null, date: null });
    expect(parseHeader("# T\nno header")).toBeNull();
  });

  it("finds the repository paths a doc refers to, and ignores the rest", () => {
    const text = "See `runtime/agents/work_items/store.py:42`, [bridge](../../electron/cli-bridge.ts), `runtime/agents/specs/`, "
      + "`does/not/exist.py`, `memex_*`, [site](https://example.com).";
    expect(referencedPaths(text, DOC, ROOT, exists)).toEqual(["electron/cli-bridge.ts", "runtime/agents/specs", "runtime/agents/work_items/store.py"]);
  });

  it("warns when referenced files changed after the validated commit, or the doc was never validated", () => {
    const text = "# T\n\n> Last validated against code: `abc1234` (2026-11-01)\n\nUses `runtime/agents/work_items/store.py`.";
    expect(checkDoc(DOC, text, ROOT, { exists, changedSince: () => [] })).toEqual([]);
    expect(checkDoc(DOC, text, ROOT, { exists, changedSince: () => ["runtime/agents/work_items/store.py"] })[0])
      .toContain("since then these files it refers to changed: runtime/agents/work_items/store.py");
    expect(checkDoc(DOC, text, ROOT, { exists, changedSince: () => { throw new Error("bad"); } })[0]).toContain("isn't in this repository's history");
    expect(checkDoc(DOC, "# T\n\n> Last validated against code: not yet\n", ROOT, { exists, changedSince: () => [] })[0]).toContain("never validated");
    expect(checkDoc(DOC, "# T\n", ROOT, { exists, changedSince: () => [] })[0]).toContain("no \"Last validated");
  });

  it("every spec doc carries the header", () => {
    for (const doc of specDocs(ROOT)) expect(parseHeader(readFileSync(doc, "utf8")), doc).not.toBeNull();
  });
});
