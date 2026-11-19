import { existsSync, realpathSync, readdirSync, statSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SkillApprovalContext, SkillApprovalStore } from "./skill-approval-store";
import { parseSkillFrontmatter } from "../src/lib/skills";

export interface LocalSkillRecord {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  sourcePath: string;
  scope: "project" | "user";
  description: string;
  modifiedAt: string;
}

function contained(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function safeRealpath(path: string, boundary: string): string | null {
  try {
    const real = realpathSync(path);
    return contained(realpathSync(boundary), real) ? real : null;
  } catch { return null; }
}

/** Reads only SKILL.md files from the three recognized skill roots. Symlinks
 * cannot redirect a skill folder or its definition outside the approved base. */
export function scanApprovedLocalSkills(
  context: SkillApprovalContext,
  store: SkillApprovalStore,
  uid: string,
  home: string,
): LocalSkillRecord[] {
  if (!store.isApproved(uid, context)) throw new Error("Local skill scan requires approval for this scope");
  const project = context.projectPath;
  if (!project || !isAbsolute(project)) throw new Error("A selected project folder is required to scan local skills");

  const results: LocalSkillRecord[] = [];
  const roots: Array<{ base: string; relative: string; scope: "project" | "user" }> = [
    { base: project, relative: ".agents/skills", scope: "project" as const },
    { base: project, relative: ".claude/skills", scope: "project" as const },
    { base: project, relative: ".codex/skills", scope: "project" as const },
  ];
  // Personal skills are session context. Project and workspace approvals never
  // authorize reads from the user's home directory.
  if (context.scope === "session") roots.push(
    { base: home, relative: ".agents/skills", scope: "user" },
    { base: home, relative: ".claude/skills", scope: "user" },
    { base: home, relative: ".codex/skills", scope: "user" },
  );

  for (const candidate of roots) {
    const root = resolve(candidate.base, candidate.relative);
    const realRoot = safeRealpath(root, candidate.base);
    if (!realRoot || !existsSync(realRoot) || !statSync(realRoot).isDirectory()) continue;
    let children: string[];
    try { children = readdirSync(realRoot); } catch { continue; }
    for (const child of children) {
      const folder = safeRealpath(join(realRoot, child), realRoot);
      if (!folder || !statSync(folder).isDirectory()) continue;
      const definition = safeRealpath(join(folder, "SKILL.md"), folder);
      if (!definition || !statSync(definition).isFile()) continue;
      try {
        const content = readFileSync(definition, "utf8");
        const frontmatter = parseSkillFrontmatter(content);
        results.push({
          id: `${candidate.scope}:${folder}`,
          name: frontmatter.name ?? child,
          version: frontmatter.version ?? "1.0",
          enabled: true,
          sourcePath: definition,
          scope: candidate.scope,
          description: frontmatter.description ?? content.split(/\r?\n/).find((line) => line.trim() && !line.startsWith("#") && !line.startsWith("-")) ?? "",
          modifiedAt: statSync(definition).mtime.toISOString(),
        });
      } catch { /* unreadable or malformed skill files are skipped */ }
    }
  }
  return results;
}
