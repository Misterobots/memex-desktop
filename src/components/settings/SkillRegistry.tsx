import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktop } from "../../lib/desktop";
import { useStore } from "../../lib/store";
import type { SkillEntry } from "../../types/memex";
import type { SkillApprovalContext, SkillApprovalScope } from "../../../electron/skill-approval-store";
import type { SkillApprovalRecord } from "../../../electron/skill-approval-store";
import { mergeSkillsByPrecedence } from "../../lib/skills";

function isUnder(path: string, root: string): boolean {
  const normalizedPath = path.replace(/[\\/]+$/, "").toLowerCase();
  const normalizedRoot = root.replace(/[\\/]+$/, "").toLowerCase();
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}\\`) || normalizedPath.startsWith(`${normalizedRoot}/`);
}

export function SkillRegistry() {
  const bridge = desktop();
  const storedProjectPath = useStore((state) => state.cwd);
  const [projectPath, setProjectPath] = useState(storedProjectPath ?? "");
  const sessionId = useStore((state) => state.activeSession("code", projectPath || undefined)?.id ?? "");
  const [workspaceRoots, setWorkspaceRoots] = useState<string[]>([]);
  const [savedApprovals, setSavedApprovals] = useState<SkillApprovalRecord[]>([]);
  const [scope, setScope] = useState<SkillApprovalScope>("session");
  const [approved, setApproved] = useState(false);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [enabled, setEnabled] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const skillsRef = useRef<SkillEntry[]>([]);

  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void Promise.all([bridge.workspace.getPolicy(), projectPath ? Promise.resolve(projectPath) : bridge.cwd()]).then(([policy, cwd]) => {
      if (cancelled) return;
      setWorkspaceRoots(policy.roots);
      if (!projectPath) setProjectPath(cwd);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [bridge, projectPath]);

  useEffect(() => {
    if (!bridge) return;
    void bridge.skills.listApprovals().then(setSavedApprovals).catch(() => setSavedApprovals([]));
  }, [bridge]);

  const containingRoot = useMemo(() => workspaceRoots
    .filter((root) => isUnder(projectPath, root))
    .sort((a, b) => b.length - a.length)[0] ?? "", [projectPath, workspaceRoots]);

  const context = useMemo<SkillApprovalContext | null>(() => {
    if (!projectPath) return null;
    if (scope === "session") return sessionId && containingRoot ? { scope, sessionId, projectPath, workspaceRoot: containingRoot } : null;
    if (scope === "project") return containingRoot ? { scope, projectPath, workspaceRoot: containingRoot } : null;
    return containingRoot ? { scope, projectPath, workspaceRoot: containingRoot } : null;
  }, [scope, sessionId, projectPath, containingRoot]);

  const serializedContext = context ? JSON.stringify(context) : "";
  useEffect(() => {
    if (!bridge || !context) { setApproved(false); return; }
    let cancelled = false;
    void bridge.skills.isApproved(context).then((result) => { if (!cancelled) setApproved(result); }).catch(() => { if (!cancelled) setApproved(false); });
    return () => { cancelled = true; };
  }, [bridge, serializedContext]);

  const scan = useCallback(async () => {
    if (!bridge || !context || !approved) return;
    setLoading(true);
    try {
      const found = mergeSkillsByPrecedence(await bridge.skills.scan(context));
      const previousSkills = skillsRef.current;
      skillsRef.current = found;
      setSkills(found);
      setEnabled((previous) => {
        const previousByName = new Map(previousSkills.map((skill) => [skill.name.trim().toLowerCase(), previous.has(skill.id)]));
        return new Set(found.filter((skill) => previousByName.get(skill.name.trim().toLowerCase()) ?? skill.enabled).map((skill) => skill.id));
      });
    } finally { setLoading(false); }
  }, [bridge, context, approved]);

  const approveAndScan = async () => {
    if (!bridge || !context) return;
    setLoading(true);
    try {
      const granted = await bridge.skills.grant(context);
      setApproved(granted);
      if (granted) {
        const found = mergeSkillsByPrecedence(await bridge.skills.scan(context));
        skillsRef.current = found;
        setSkills(found);
        setEnabled(new Set(found.map((skill) => skill.id)));
      }
    } finally { setLoading(false); }
  };

  const revoke = async () => {
    if (!bridge || !context) return;
    await bridge.skills.revoke(context);
    setApproved(false);
    setSkills([]);
    skillsRef.current = [];
    if (scope !== "session") setSavedApprovals(await bridge.skills.listApprovals());
  };

  const revokeSaved = async (grant: SkillApprovalRecord) => {
    if (!bridge) return;
    const grantContext: SkillApprovalContext = grant.scope === "workspace"
      ? { scope: "workspace", workspaceRoot: grant.path, projectPath: grant.path }
      : { scope: "project", projectPath: grant.path };
    await bridge.skills.revoke(grantContext);
    setSavedApprovals((current) => current.filter((item) => item.scope !== grant.scope || item.path !== grant.path));
    if ((grant.scope === "project" && scope === "project" && grant.path === projectPath)
      || (grant.scope === "workspace" && scope === "workspace" && grant.path === containingRoot)) {
      setApproved(false);
      setSkills([]);
      skillsRef.current = [];
    }
  };

  const toggle = (id: string) => setEnabled((previous) => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const handleExport = async () => {
    if (!bridge || !skills.length) return;
    setExporting(true);
    const payload = JSON.stringify(skills.map((skill) => ({ ...skill, enabled: enabled.has(skill.id) })), null, 2);
    const destination = `${await bridge.path("home")}/Desktop/memex-skills-export.json`;
    try { await bridge.fs.writeFile(destination, payload); alert(`Exported to ${destination}`); }
    catch (error: unknown) { alert(`Export failed: ${(error as Error).message}`); }
    finally { setExporting(false); }
  };

  if (!bridge) return null;
  const scopeDescription = scope === "session"
    ? "This conversation and your personal skill library. Cleared when the app closes."
    : scope === "project"
      ? "This project's skill folders across future sessions."
      : "Skills in the selected project inside this configured workspace.";

  return <div className="space-y-3">
    <section className="rounded-lg border border-border/50 bg-surface2/20 p-3 space-y-3">
      <div>
        <h3 className="text-sm font-medium text-text">Local skill access</h3>
        <p className="mt-1 text-xs text-muted">Memex reads only SKILL.md files in recognized skill folders after you approve. Session scope includes personal skills; Project and Workspace scopes stay inside the selected project. This does not approve general file access, writes, commands, or tools.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="skill-approval-scope" className="text-xs text-muted">Approval scope</label>
        <select id="skill-approval-scope" value={scope} onChange={(event) => { setScope(event.target.value as SkillApprovalScope); setSkills([]); }}
          className="rounded-md border border-border/60 bg-surface px-2 py-1 text-xs text-text">
          <option value="session" disabled={!projectPath || !sessionId || !containingRoot}>Session</option>
          <option value="project" disabled={!projectPath || !containingRoot}>Project</option>
          <option value="workspace" disabled={!projectPath || !containingRoot}>Workspace</option>
        </select>
        <span className="text-xs text-muted">{scopeDescription}</span>
      </div>
      <p className="text-[11px] font-mono text-muted/70 break-all">{scope === "workspace" ? containingRoot || "No configured workspace contains the selected project" : projectPath || "No project selected"}</p>
      {!context && <p className="text-xs text-amber-400">Select a project inside a configured workspace. Session approval also needs an active Code conversation.</p>}
      <div className="flex flex-wrap gap-2">
        {!approved ? <button onClick={approveAndScan} disabled={!context || loading}
          className="rounded-lg bg-accent px-3 py-1.5 text-xs text-white disabled:opacity-40">Approve and scan skills</button> : <>
          <button onClick={scan} disabled={loading} className="rounded-lg border border-border/60 px-3 py-1.5 text-xs text-text disabled:opacity-40">{loading ? "Scanning…" : "Scan skills"}</button>
          <button onClick={revoke} className="rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted hover:text-text">Revoke {scope} approval</button>
        </>}
        <button onClick={handleExport} disabled={exporting || skills.length === 0}
          className="rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted disabled:opacity-40">Export JSON</button>
      </div>
      {savedApprovals.length > 0 && <div className="border-t border-border/40 pt-2">
        <p className="mb-2 text-[11px] font-medium text-muted">Saved skill approvals</p>
        <div className="space-y-1.5">
          {savedApprovals.map((grant) => <div key={`${grant.scope}:${grant.path}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface2/30 px-2.5 py-2">
            <span className="min-w-0 break-all text-[11px] text-muted"><span className="mr-2 text-accent2">{grant.scope}</span>{grant.path}</span>
            <button onClick={() => void revokeSaved(grant)} className="rounded border border-border/60 px-2 py-1 text-[10px] text-muted hover:text-text">Revoke</button>
          </div>)}
        </div>
      </div>}
    </section>

    {!loading && approved && skills.length === 0 && <p className="text-xs text-muted">No skills loaded. Choose “Scan skills” to review recognized local skill folders.</p>}
    {!loading && !approved && <p className="text-xs text-muted">No local skill folders have been read in this view.</p>}
    <div className="space-y-1.5">
      {skills.map((skill) => <div key={skill.id} className="flex items-start gap-3 rounded-lg border border-border/40 bg-surface2/30 px-3 py-2">
        <button onClick={() => toggle(skill.id)} role="switch" aria-label={`Enable ${skill.name}`} aria-checked={enabled.has(skill.id)}
          className={`relative mt-0.5 h-4.5 w-8 flex-shrink-0 rounded-full transition-colors ${enabled.has(skill.id) ? "bg-accent" : "border border-border/60 bg-surface2"}`}>
          <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-all ${enabled.has(skill.id) ? "left-[18px]" : "left-0.5"}`} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2"><span className="text-sm font-medium text-text">{skill.name}</span><span className="text-[10px] text-muted">v{skill.version}</span><span className="text-[10px] text-accent2">{skill.scope}</span></div>
          {skill.description && <p className="mt-0.5 truncate text-xs text-muted">{skill.description.slice(0, 80)}</p>}
          <p className="mt-0.5 truncate font-mono text-[10px] text-muted/60">{skill.sourcePath}</p>
        </div>
      </div>)}
    </div>
  </div>;
}
