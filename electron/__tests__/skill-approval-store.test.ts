import { afterEach, describe, expect, it, vi } from "vitest";
// vite-plugin-electron-renderer aliases Node builtins to require-based shims,
// which cannot execute in Vitest's ESM context. Return the real Node builtins.
vi.mock("node:fs", () => process.getBuiltinModule("node:fs"));
vi.mock("node:os", () => process.getBuiltinModule("node:os"));
vi.mock("node:path", () => process.getBuiltinModule("node:path"));
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillApprovalStore } from "../skill-approval-store";

const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "memex-skill-approvals-"));
  dirs.push(dir);
  const userData = join(dir, "profile");
  mkdirSync(userData);
  return { dir, userData, workspace: join(dir, "workspace"), project: join(dir, "workspace", "project") };
}

afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("SkillApprovalStore", () => {
  it("isolates session and project grants and keeps session grants in memory only", () => {
    const f = fixture();
    const store = new SkillApprovalStore(f.userData);
    const session = { scope: "session" as const, sessionId: "s1", projectPath: f.project };
    const project = { scope: "project" as const, projectPath: f.project };
    expect(store.grant("user", session)).toBe(true);
    expect(store.isApproved("user", session)).toBe(true);
    expect(store.isApproved("user", { ...session, sessionId: "s2" })).toBe(false);
    expect(store.grant("user", project)).toBe(true);
    expect(store.isApproved("user", project)).toBe(true);
    expect(new SkillApprovalStore(f.userData).isApproved("user", session)).toBe(false);
    expect(new SkillApprovalStore(f.userData).isApproved("user", project)).toBe(true);
  });

  it("isolates workspace grants by exact configured root and revokes them", () => {
    const f = fixture();
    const store = new SkillApprovalStore(f.userData);
    const workspace = { scope: "workspace" as const, workspaceRoot: f.workspace, projectPath: f.project };
    expect(store.grant("user", workspace)).toBe(true);
    expect(store.isApproved("user", workspace)).toBe(true);
    expect(store.isApproved("user", { ...workspace, workspaceRoot: f.dir })).toBe(false);
    expect(store.revoke("user", workspace)).toBe(true);
    expect(store.isApproved("user", workspace)).toBe(false);
  });

  it("fails closed for malformed persisted data and invalid paths", () => {
    const f = fixture();
    writeFileSync(join(f.userData, "skill-approvals.json"), "{broken", "utf8");
    const store = new SkillApprovalStore(f.userData);
    expect(store.isApproved("user", { scope: "project", projectPath: f.project })).toBe(false);
    expect(store.grant("user", { scope: "project", projectPath: "relative/path" })).toBe(false);
    expect(store.isApproved("user", { scope: "workspace", workspaceRoot: "relative" })).toBe(false);
    expect(store.grant("user", { scope: "session", sessionId: "s", projectPath: "relative/path" })).toBe(false);
  });
});
