/**
 * External harnesses (plans H1–H3, H0 section 5a). Per provider: consent (revocable), a write-only API key, and the
 * pinned image layer. `HarnessConsentDialog` is what a team member's runtime picker shows before first use (C14).
 */
import { useCallback, useEffect, useState } from "react";
import { desktop } from "../../lib/desktop";
import {
  deleteHarnessKey, giveConsent, harnessStatus, HARNESS_LABEL, revokeConsent, saveHarnessKey,
  type HarnessRuntime, type HarnessStatus,
} from "../../lib/harness-api";

const btn = "rounded-lg border border-border/50 px-3 py-1.5 text-xs text-text disabled:opacity-50";

export function HarnessConsentDialog({ runtime, notice, onDecide }: {
  runtime: HarnessRuntime; notice: string; onDecide: (allowed: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const allow = async () => {
    setBusy(true);
    const r = await giveConsent(runtime);
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    onDecide(true);
  };
  return (
    <div role="dialog" aria-label={`Allow ${HARNESS_LABEL[runtime]}`} className="space-y-2 rounded-lg border border-yellow/40 bg-yellow/5 p-3 text-xs">
      <p className="font-medium text-text">Run this member on {HARNESS_LABEL[runtime]}?</p>
      <p className="text-muted">{notice}</p>
      <p className="text-muted">It runs inside Memex's sandbox: a git worktree of your project, no access to your home folder, and network access only to its provider. Its changes come back as a diff for you to review.</p>
      {error && <p role="alert" className="text-red">{error}</p>}
      <div className="flex gap-2">
        <button type="button" className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50" disabled={busy} onClick={() => void allow()}>Allow</button>
        <button type="button" className={btn} onClick={() => onDecide(false)}>Don't allow</button>
      </div>
    </div>
  );
}

export function HarnessSettings() {
  const [status, setStatus] = useState<HarnessStatus | null>(null);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [building, setBuilding] = useState(false);

  const refresh = useCallback(async () => {
    const r = await harnessStatus();
    if (r.ok) setStatus(r.value); else setMessage(r.error);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const save = async (rt: HarnessRuntime) => {
    const r = await saveHarnessKey(rt, keys[rt] ?? "");
    setMessage(r.ok ? `${HARNESS_LABEL[rt]} key saved. It can't be shown again.` : r.error);
    setKeys((k) => ({ ...k, [rt]: "" }));
    void refresh();
  };

  const build = async () => {
    const sandbox = desktop()?.sandbox;
    if (!sandbox?.buildHarness) { setMessage("The harness image can only be built in Memex Desktop."); return; }
    setBuilding(true);
    const r = await sandbox.buildHarness();
    setBuilding(false);
    setMessage(r.status === "ok" ? "The Claude Code and Codex image is ready." : r.message ?? "The image build failed.");
  };

  if (!status) return <p className="text-xs text-muted">{message || "Loading…"}</p>;
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted">Team members can run on Claude Code or Codex instead of Memex's own agent. They always run inside the sandbox, limited to a worktree of the project and their provider's API. Caps per run: {status.caps.max_turns} turns, US${status.caps.budget_usd.toFixed(2)}, {status.caps.wall_clock_min} minutes. To change them for one member, set harness: on that member in the team's spec file.</p>
      {(Object.keys(status.harnesses) as HarnessRuntime[]).map((rt) => {
        const h = status.harnesses[rt];
        return (
          <section key={rt} aria-label={HARNESS_LABEL[rt]} className="space-y-2 rounded-lg border border-border/60 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-text">{HARNESS_LABEL[rt]}</span>
              <span className="text-faint">v{h.version}</span>
              <span className={h.consent ? "text-green" : "text-muted"}>{h.consent ? "allowed" : "not allowed"}</span>
              <span className={h.credential ? "text-green" : "text-muted"}>{h.credential ? "key saved" : "no key"}</span>
              {h.consent && <button type="button" className={btn} onClick={() => void revokeConsent(rt).then(refresh)}>Revoke consent</button>}
            </div>
            <p className="text-muted">{h.notice}</p>
            <div className="flex gap-2">
              <label className="sr-only" htmlFor={`key-${rt}`}>{HARNESS_LABEL[rt]} API key</label>
              <input id={`key-${rt}`} type="password" autoComplete="off" value={keys[rt] ?? ""} placeholder={rt === "claude-code" ? "sk-ant-…" : "sk-…"}
                onChange={(e) => setKeys((k) => ({ ...k, [rt]: e.target.value }))}
                className="min-w-0 flex-1 rounded-md border border-border/60 bg-surface2 px-2 py-1 text-xs text-text" />
              <button type="button" className={btn} disabled={!keys[rt]} onClick={() => void save(rt)}>Save key</button>
              {h.credential && <button type="button" className={btn} onClick={() => void deleteHarnessKey(rt).then(refresh)}>Delete key</button>}
            </div>
          </section>
        );
      })}
      <div className="flex items-center gap-3">
        <button type="button" className={btn} disabled={building} onClick={() => void build()}>{building ? "Building…" : "Build the harness image"}</button>
        <code className="text-[11px] text-faint">{status.image}</code>
      </div>
      {message && <p role="status" className="text-xs text-muted">{message}</p>}
    </div>
  );
}
