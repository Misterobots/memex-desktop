/**
 * Import and export of `.memexteam` bundles (plan A5). Import is preview first: the runtime checks every hash and
 * says what would be written. Bundled skills must be approved before anything is installed; approval is recorded in
 * skill-approval-store for the folder the skills unpack into.
 */
import { useState } from "react";
import { desktop } from "../../lib/desktop";
import { exportBundle, installBundle, previewBundle, type BundlePlan } from "../../lib/specs-api";

const btn = "rounded-md border border-border/60 px-2.5 py-1 text-xs text-muted hover:text-text disabled:opacity-50";

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Save a bundle the runtime produced, as a file download. */
export async function downloadBundle(teamRef: string): Promise<string | null> {
  const r = await exportBundle(teamRef);
  if (!r.ok) return r.issues.join("; ");
  const bin = atob(r.value.data_b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = r.value.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return null;
}

export function BundleImport({ onInstalled }: { onInstalled: (teamRef: string) => void }) {
  const [data, setData] = useState<string | null>(null);
  const [plan, setPlan] = useState<BundlePlan | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [approve, setApprove] = useState(false);
  const [busy, setBusy] = useState(false);

  const pick = async (file: File | undefined) => {
    setPlan(null); setIssues([]); setApprove(false);
    if (!file) return;
    const b64 = await toBase64(file);
    setData(b64);
    const r = await previewBundle(b64);
    if (!r.ok) { setIssues(r.issues); return; }
    setPlan(r.value);
    if (r.value.issues.length) setIssues(r.value.issues);
  };

  const install = async () => {
    if (!data || !plan) return;
    setBusy(true); setIssues([]);
    try {
      if (plan.skills.length) {
        const bundles = desktop()?.bundles;
        if (!bundles) { setIssues(["Bundled skills can only be approved in Memex Desktop."]); return; }
        if (!(await bundles.approveSkills(plan.skills_root))) { setIssues(["The skill approval wasn't recorded."]); return; }
      }
      const r = await installBundle(data, plan.skills.map((s) => s.sha256));
      if (!r.ok) { setIssues(r.issues); return; }
      setPlan(null); setData(null);
      onInstalled(r.value.team);
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-2 rounded-lg border border-border/60 p-3 text-xs">
      <label className="block text-muted">Import a team (.memexteam)
        <input type="file" accept=".memexteam,application/zip" aria-label="Team bundle file" className="mt-1 block text-[11px]"
          onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      {issues.length > 0 && (
        <div role="alert" className="rounded border border-yellow/40 bg-yellow/5 p-2 text-yellow">
          Not imported:
          <ul className="list-disc pl-5 text-muted">{issues.map((i) => <li key={i}>{i}</li>)}</ul>
        </div>
      )}
      {plan && plan.issues.length === 0 && (
        <div className="space-y-2">
          <p className="text-text">Imports <span className="font-mono">user:{plan.team_id}</span> with {plan.agents.length} agent{plan.agents.length === 1 ? "" : "s"}{plan.agents.length ? ` (${plan.agents.join(", ")})` : ""}.</p>
          {plan.requires_modules.length > 0 && <p className="text-muted">Needs modules: {plan.requires_modules.join(", ")}</p>}
          {plan.replaces.length > 0 && <p className="text-yellow">Replaces your existing {plan.replaces.join(", ")}.</p>}
          {plan.skills.length > 0 && (
            <div className="space-y-1 rounded border border-border/60 p-2">
              <p className="text-text">This bundle brings skills that its agents will use:</p>
              <ul className="list-disc pl-5 text-muted">{plan.skills.map((s) => <li key={s.name}><span className="font-mono">{s.name}</span> <span className="text-faint">{s.sha256.slice(0, 12)}</span></li>)}</ul>
              <label className="flex items-center gap-2 text-text">
                <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />
                I've checked these skills and approve them
              </label>
            </div>
          )}
          <button type="button" className={btn} disabled={busy || (plan.skills.length > 0 && !approve)} onClick={() => void install()}>
            {plan.skills.length ? "Approve skills and import" : "Import"}
          </button>
        </div>
      )}
    </div>
  );
}
