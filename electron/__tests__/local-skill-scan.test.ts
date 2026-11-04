import { afterEach, describe, expect, it, vi } from "vitest";
// vite-plugin-electron-renderer aliases Node builtins to require-based shims,
// which cannot execute in Vitest's ESM context. Return the real Node builtins.
vi.mock("node:fs", () => process.getBuiltinModule("node:fs"));
vi.mock("node:os", () => process.getBuiltinModule("node:os"));
vi.mock("node:path", () => process.getBuiltinModule("node:path"));
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillApprovalStore } from "../skill-approval-store";
import { scanApprovedLocalSkills } from "../local-skill-scan";

const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "memex-skill-scan-"));
  dirs.push(dir);
  const userData = join(dir, "profile"); mkdirSync(userData);
  const project = join(dir, "project"); mkdirSync(project);
  const home = join(dir, "home"); mkdirSync(home);
  const skillDir = join(project, ".agents", "skills", "local-helper"); mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), "---\nname: Local Helper\nversion: 2\ndescription: A local skill\n---\n# Body", "utf8");
  return { dir, project, home, userData, skillDir };
}

afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("scanApprovedLocalSkills", () => {
  it("requires an explicit grant and scans only recognized skill folders", () => {
    const f = fixture();
    const store = new SkillApprovalStore(f.userData);
    const context = { scope: "project" as const, projectPath: f.project };
    expect(() => scanApprovedLocalSkills(context, store, "user", f.home)).toThrow(/requires approval/);

    const unrelated = join(f.project, ".claude", "session-env"); mkdirSync(unrelated, { recursive: true });
    writeFileSync(join(unrelated, "SKILL.md"), "This is not a recognized skill folder", "utf8");
    const personal = join(f.home, ".agents", "skills", "personal-helper"); mkdirSync(personal, { recursive: true });
    writeFileSync(join(personal, "SKILL.md"), "---\nname: Personal Helper\n---\n", "utf8");
    store.grant("user", context);
    const result = scanApprovedLocalSkills(context, store, "user", f.home);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ name: "Local Helper", version: "2", scope: "project" });
    expect(result[0].sourcePath).toContain("local-helper");

    const session = { scope: "session" as const, sessionId: "current", projectPath: f.project };
    store.grant("user", session);
    expect(scanApprovedLocalSkills(session, store, "user", f.home).map((skill) => skill.name).sort())
      .toEqual(["Local Helper", "Personal Helper"]);

    const workspace = { scope: "workspace" as const, workspaceRoot: f.dir, projectPath: f.project };
    store.grant("user", workspace);
    expect(scanApprovedLocalSkills(workspace, store, "user", f.home).map((skill) => skill.name))
      .toEqual(["Local Helper"]);
  });

  it("does not follow a skill symlink outside the approved project root", () => {
    const f = fixture();
    const outside = join(f.dir, "outside"); mkdirSync(outside);
    writeFileSync(join(outside, "SKILL.md"), "---\nname: Escaped\n---\n", "utf8");
    const link = join(f.project, ".codex", "skills", "escaped"); mkdirSync(join(f.project, ".codex", "skills"), { recursive: true });
    try { symlinkSync(outside, link, "junction"); }
    catch { return; } // Windows without symlink privileges cannot exercise the escape case.
    const store = new SkillApprovalStore(f.userData);
    const context = { scope: "project" as const, projectPath: f.project };
    store.grant("user", context);
    const scanned = scanApprovedLocalSkills(context, store, "user", f.home);
    expect(scanned.map((skill) => skill.name)).toEqual(["Local Helper"]);
    expect(scanned.some((skill) => skill.name === "Escaped")).toBe(false);
  });
});
