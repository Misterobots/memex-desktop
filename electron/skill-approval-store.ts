/**
 * Explicit local-skill discovery grants. These grants are separate from the
 * workspace filesystem firewall: they authorize reading recognized skill
 * definitions for one conversation, one project, or one workspace only.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, normalize, resolve } from "node:path";

export type SkillApprovalScope = "session" | "project" | "workspace";

export interface SkillApprovalContext {
  scope: SkillApprovalScope;
  sessionId?: string;
  projectPath?: string;
  workspaceRoot?: string;
}

export interface SkillApprovalRecord {
  scope: Exclude<SkillApprovalScope, "session">;
  path: string;
}

type Persisted = Record<string, SkillApprovalRecord[]>;

function canonicalPath(value: string): string {
  const absolute = normalize(resolve(value));
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function contextKey(context: SkillApprovalContext): string | null {
  if (context.scope === "session") {
    const sessionId = context.sessionId?.trim();
    const project = context.projectPath?.trim();
    const workspace = context.workspaceRoot?.trim();
    if (!sessionId || (!project && !workspace)) return null;
    if ((project && !isAbsolute(project)) || (workspace && !isAbsolute(workspace))) return null;
    return `session:${encodeURIComponent(sessionId)}:${canonicalPath(project || workspace!)}`;
  }
  const path = context.scope === "project" ? context.projectPath : context.workspaceRoot;
  if (!path?.trim() || !isAbsolute(path)) return null;
  return `${context.scope}:${canonicalPath(path)}`;
}

export class SkillApprovalStore {
  private readonly filePath: string;
  private persisted: Persisted = {};
  private readonly sessions = new Map<string, Set<string>>();

  constructor(userData: string) {
    this.filePath = resolve(userData, "skill-approvals.json");
    this.load();
  }

  isApproved(uid: string, context: SkillApprovalContext): boolean {
    const owner = this.owner(uid);
    const key = contextKey(context);
    if (!key) return false;
    if (context.scope === "session") return this.sessions.get(owner)?.has(key) ?? false;
    return this.persisted[owner]?.some((grant) => `${grant.scope}:${canonicalPath(grant.path)}` === key) ?? false;
  }

  grant(uid: string, context: SkillApprovalContext): boolean {
    const owner = this.owner(uid);
    const key = contextKey(context);
    if (!key) return false;
    if (context.scope === "session") {
      const grants = this.sessions.get(owner) ?? new Set<string>();
      grants.add(key);
      this.sessions.set(owner, grants);
      return true;
    }

    const path = context.scope === "project" ? context.projectPath : context.workspaceRoot;
    if (!path || !isAbsolute(path)) return false;
    const previous = this.persisted[owner] ?? [];
    const next = previous.filter((grant) => !(grant.scope === context.scope && canonicalPath(grant.path) === canonicalPath(path)));
    next.push({ scope: context.scope, path: normalize(resolve(path)) });
    this.persisted[owner] = next;
    if (this.persist()) return true;
    if (previous.length) this.persisted[owner] = previous;
    else delete this.persisted[owner];
    return false;
  }

  revoke(uid: string, context: SkillApprovalContext): boolean {
    const owner = this.owner(uid);
    const key = contextKey(context);
    if (!key) return false;
    if (context.scope === "session") return this.sessions.get(owner)?.delete(key) ?? false;
    const previous = this.persisted[owner] ?? [];
    const next = previous.filter((grant) => `${grant.scope}:${canonicalPath(grant.path)}` !== key);
    if (next.length === previous.length) return false;
    if (next.length) this.persisted[owner] = next;
    else delete this.persisted[owner];
    if (this.persist()) return true;
    this.persisted[owner] = previous;
    return false;
  }

  list(uid: string): SkillApprovalRecord[] {
    return (this.persisted[this.owner(uid)] ?? []).map((grant) => ({ ...grant }));
  }

  clearSession(uid?: string): void {
    if (uid === undefined) this.sessions.clear();
    else this.sessions.delete(this.owner(uid));
  }

  private owner(uid: string): string {
    return encodeURIComponent(uid.trim() || "desktop");
  }

  private load(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf-8")) as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      const parsed: Persisted = Object.create(null) as Persisted;
      for (const [owner, grants] of Object.entries(raw)) {
        if (!Array.isArray(grants)) continue;
        const safe = grants.filter((value): value is SkillApprovalRecord => {
          if (!value || typeof value !== "object") return false;
          const grant = value as Partial<SkillApprovalRecord>;
          return (grant.scope === "project" || grant.scope === "workspace")
            && typeof grant.path === "string" && isAbsolute(grant.path);
        }).map((grant) => ({ scope: grant.scope, path: normalize(resolve(grant.path)) }));
        if (safe.length) parsed[owner] = safe;
      }
      this.persisted = parsed;
    } catch {
      // Invalid grants never widen local-skill access.
      this.persisted = {};
    }
  }

  private persist(): boolean {
    try {
      const parent = dirname(this.filePath);
      if (!existsSync(parent)) return false;
      writeFileSync(this.filePath, JSON.stringify(this.persisted, null, 2), "utf-8");
      return true;
    } catch {
      return false;
    }
  }
}
