import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approveBundleSkills, bundleSkillsApproved, isBundleSkillsRoot } from "../bundle-approval";
import { SkillApprovalStore } from "../skill-approval-store";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("bundle skill approval (A5)", () => {
  it("records a grant for one team folder in bundle-skills, in the skill approval store", () => {
    dir = mkdtempSync(join(tmpdir(), "memex-bundle-approval-"));
    const data = join(dir, "harness-data");
    const store = new SkillApprovalStore(dir);
    const root = join(data, "bundle-skills", "careful-team");
    expect(bundleSkillsApproved(store, "alice", data, root)).toBe(false);
    expect(approveBundleSkills(store, "alice", data, root)).toBe(true);
    expect(bundleSkillsApproved(store, "alice", data, root)).toBe(true);
    expect(bundleSkillsApproved(store, "bob", data, root)).toBe(false);
    expect(new SkillApprovalStore(dir).isApproved("alice", { scope: "workspace", workspaceRoot: root })).toBe(true);
  });

  it("refuses anything outside a single bundle-skills team folder", () => {
    dir = mkdtempSync(join(tmpdir(), "memex-bundle-approval-"));
    const data = join(dir, "harness-data");
    const store = new SkillApprovalStore(dir);
    for (const bad of [join(data, "bundle-skills"), join(data, "bundle-skills", "a", "b"), join(data, "bundle-skills", "..", "x"),
                       join(dir, "elsewhere"), "relative/path", ""]) {
      expect(isBundleSkillsRoot(data, bad)).toBe(false);
      expect(() => approveBundleSkills(store, "alice", data, bad)).toThrow();
    }
  });
});
