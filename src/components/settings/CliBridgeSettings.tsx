/** Settings card for the memex CLI and MCP bridge (plan I1). Mirrors the PocketPal card; loopback only. */
import { useCallback, useEffect, useState } from "react";
import { desktop } from "../../lib/desktop";

type Status = { state: string; url: string | null; lockPath: string | null; lastError: string | null };

export function CliBridgeSettings() {
  const bridge = desktop();
  const [status, setStatus] = useState<Status>({ state: "disabled", url: null, lockPath: null, lastError: null });
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    if (!bridge?.cliBridge) return;
    try { setStatus(await bridge.cliBridge.status()); }
    catch { setStatus({ state: "failed", url: null, lockPath: null, lastError: "Could not read the CLI bridge status." }); }
  }, [bridge]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!bridge?.cliBridge) return <p className="text-xs text-muted">The CLI bridge is available in Memex Desktop.</p>;

  const enable = async () => {
    setBusy(true); setMessage(""); setSecret("");
    try {
      const result = await bridge.cliBridge!.enable();
      setStatus(result.status);
      if (result.clientSecret) setSecret(result.clientSecret);
      if (result.status.lastError) setMessage(result.status.lastError);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not start the CLI bridge."); }
    finally { setBusy(false); }
  };

  const disable = async () => {
    setBusy(true); setSecret(""); setMessage("");
    try { setStatus(await bridge.cliBridge!.disable()); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not stop the CLI bridge."); }
    finally { setBusy(false); }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(secret); setMessage("Key copied. Give it to `memex auth login` now; Memex won't show it again."); }
    catch { setMessage("Clipboard access failed. Select and copy the key manually."); }
  };

  const on = status.state !== "disabled";
  return <div className="space-y-3">
    <p className="text-xs text-muted">Lets the <code>memex</code> command and its MCP server (for Claude Code and other agents) see and control runs on this PC. It listens on this computer only, and only while Memex's runtime is running; it never starts Memex. It uses its own key; the runtime's launch secret stays inside Memex. The <span className="text-text">CLI and MCP bridge</span> permission must also be on.</p>
    <div className="flex flex-wrap items-center gap-3">
      <span className="rounded-full border border-border/50 px-2 py-1 text-xs text-muted">{status.state.replace(/-/g, " ")}</span>
      {status.url && <code className="text-xs text-text">{status.url}</code>}
      {on ? <button disabled={busy} onClick={() => void disable()} className="rounded-lg border border-border/50 px-3 py-1.5 text-xs text-text disabled:opacity-50">Turn off and revoke key</button>
        : <button disabled={busy} onClick={() => void enable()} className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs text-accent disabled:opacity-50">{busy ? "Starting…" : "Turn on and create key"}</button>}
      {on && <button disabled={busy} onClick={() => void enable()} className="rounded-lg border border-border/50 px-3 py-1.5 text-xs text-muted disabled:opacity-50">Rotate key</button>}
    </div>
    {secret && <div className="space-y-2 rounded-lg border border-yellow/30 bg-yellow/5 p-3">
      <p className="text-xs text-yellow">Copy this key into <code>memex auth login</code> now. It is shown once; rotate it to get a new one (the old one stops working).</p>
      <div className="flex items-center gap-2"><code className="min-w-0 flex-1 break-all select-all text-xs text-text">{secret}</code><button onClick={() => void copy()} className="shrink-0 rounded-lg border border-border/50 px-3 py-1.5 text-xs text-text">Copy</button></div>
    </div>}
    {status.lockPath && <p className="text-[11px] text-faint">Runtime lock: <code>{status.lockPath}</code></p>}
    {(status.lastError || message) && <p className="text-xs text-yellow">{message || status.lastError}</p>}
  </div>;
}
