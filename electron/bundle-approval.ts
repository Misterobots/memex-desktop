/**
 * Skill approval for `.memexteam` imports (plan A5). A bundle's skills are unpacked into
 * `<harness data>/bundle-skills/<team>`, which is not one of the user's workspaces, so the generic
 * `skills:grant` route (limited to workspace roots) can't approve it. This grants exactly that folder in the
 * same SkillApprovalStore, and nothing outside `bundle-skills` is accepted.
 */
import { isAbsolute, relative, resolve } from "node:path";
import type { SkillApprovalStore } from "./skill-approval-store";

export function bundleSkillsBase(harnessDataDir: string): string {
  return resolve(harnessDataDir, "bundle-skills");
}

/** True when `skillsRoot` is a single team folder directly inside bundle-skills. */
export function isBundleSkillsRoot(harnessDataDir: string, skillsRoot: string): boolean {
  if (!skillsRoot || !isAbsolute(skillsRoot)) return false;
  const rel = relative(bundleSkillsBase(harnessDataDir), resolve(skillsRoot));
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel) && !/[\\/]/.test(rel);
}

export function approveBundleSkills(store: SkillApprovalStore, uid: string, harnessDataDir: string, skillsRoot: string) {
  if (!isBundleSkillsRoot(harnessDataDir, skillsRoot)) {
    throw new Error("Only a team folder inside Memex's bundle-skills folder can be approved here.");
  }
  return store.grant(uid, { scope: "workspace", workspaceRoot: resolve(skillsRoot) });
}

export function bundleSkillsApproved(store: SkillApprovalStore, uid: string, harnessDataDir: string, skillsRoot: string): boolean {
  return isBundleSkillsRoot(harnessDataDir, skillsRoot)
    && store.isApproved(uid, { scope: "workspace", workspaceRoot: resolve(skillsRoot) });
}
