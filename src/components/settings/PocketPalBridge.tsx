import { useCallback, useEffect, useState } from "react";
import { desktop } from "../../lib/desktop";

type Status = { state: string; url: string | null; lastError: string | null };

export function PocketPalBridge() {
  const bridge = desktop();
  const [status, setStatus] = useState<Status>({ state: "disabled", url: null, lastError: null });
  const [pairingSecret, setPairingSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    if (!bridge?.mobileBridge) return;
    try { setStatus(await bridge.mobileBridge.status()); }
    catch { setStatus({ state: "failed", url: null, lastError: "Could not read PocketPal bridge status." }); }
  }, [bridge]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!bridge?.mobileBridge) return <p className="text-xs text-muted">PocketPal bridge setup is available in Memex Desktop.</p>;

  const enable = async () => {
    setBusy(true); setMessage(""); setPairingSecret("");
    try {
      const result = await bridge.mobileBridge.enableAndPair();
      setStatus(result.status);
      if (result.pairingSecret) setPairingSecret(result.pairingSecret);
      else setMessage(result.status.lastError || "Bridge did not start.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not start PocketPal bridge."); }
    finally { setBusy(false); }
  };

  const disable = async () => {
    setBusy(true); setPairingSecret(""); setMessage("");
    try { setStatus(await bridge.mobileBridge.disable()); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not stop PocketPal bridge."); }
    finally { setBusy(false); }
  };

  const copySecret = async () => {
    try { await navigator.clipboard.writeText(pairingSecret); setMessage("Pairing key copied. Paste it into PocketPal now; Memex will not show it again."); }
    catch { setMessage("Clipboard access failed. Select and copy the pairing key manually."); }
  };

  return <div className="space-y-3">
    <p className="text-xs text-muted">Expose one authenticated PocketPal request route on this PC while Memex's managed runtime is ready. The harness stays on loopback and its launch secret stays inside Memex. Pairing uses a separate key.</p>
    <div className="flex flex-wrap items-center gap-3">
      <span className="rounded-full border border-border/50 px-2 py-1 text-xs text-muted">{status.state}</span>
      {status.url && <code className="text-xs text-text">{status.url}</code>}
      {status.state === "ready" ? <button disabled={busy} onClick={() => void disable()} className="rounded-lg border border-border/50 px-3 py-1.5 text-xs text-text disabled:opacity-50">Disable and revoke key</button>
        : <button disabled={busy} onClick={() => void enable()} className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs text-accent disabled:opacity-50">{busy ? "Starting…" : "Enable and create pairing key"}</button>}
    </div>
    {pairingSecret && <div className="space-y-2 rounded-lg border border-yellow/30 bg-yellow/5 p-3">
      <p className="text-xs text-yellow">Copy this key into PocketPal now. It is shown once; use “Enable and create pairing key” again to rotate it.</p>
      <div className="flex items-center gap-2"><code className="min-w-0 flex-1 break-all select-all text-xs text-text">{pairingSecret}</code><button onClick={() => void copySecret()} className="shrink-0 rounded-lg border border-border/50 px-3 py-1.5 text-xs text-text">Copy</button></div>
    </div>}
    {(status.lastError || message) && <p className="text-xs text-yellow">{message || status.lastError}</p>}
    <p className="text-[11px] text-yellow">This bridge currently uses unencrypted HTTP. Pairing keys and request contents can be observed on the network; enable it only on a trusted home network. The listener uses the Memex PC’s private IPv4 interface on port 8765. Phone reachability across your Wi-Fi subnets and Windows Firewall access must be checked during testing.</p>
  </div>;
}
