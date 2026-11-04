import { useEffect, useRef, useState } from "react";
import { desktop, type SandboxSetupResult, type SandboxStatus } from "../../lib/desktop";

/** Ask the app to make sure the sandbox is ready: starts it if it is set up, otherwise
 * opens the setup dialog (SandboxGate). Fire-and-forget. */
export function requestSandbox(): void {
  window.dispatchEvent(new Event("memex:sandbox-required"));
}

/** Why the sandbox exists, said the same way wherever it is offered. */
export function SandboxExplainer() {
  return (
    <div className="space-y-1.5 text-xs text-muted">
      <p className="text-sm text-text">Code needs a sandbox container</p>
      <p>
        Agents doing Code work run inside their own disposable container, one per run, rather than directly on
        your computer. That gives you security, oversight and control over agentic work: an agent can only touch
        the project folder it was given, every change is visible, and the container is thrown away afterwards.
      </p>
      <p>
        Memex sets this up itself using WSL 2, which is built into Windows. No Docker Desktop is needed. Setup
        downloads about 100 MB and takes a few minutes. If WSL 2 isn&rsquo;t turned on yet, Windows will ask for
        permission and may need a restart.
      </p>
    </div>
  );
}

const STATE_TEXT: Record<SandboxStatus["state"], string> = {
  unsupported: "Not available on this computer",
  "wsl-missing": "WSL 2 is not turned on yet",
  "not-installed": "Not set up yet",
  stopped: "Set up, not running",
  running: "Running",
};

/** Status, a Set up button with a live log, and the outcome. */
export function SandboxSetup({ onReady }: { onReady?: () => void }) {
  const sandbox = desktop()?.sandbox;
  const [status, setStatus] = useState<SandboxStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [result, setResult] = useState<SandboxSetupResult | null>(null);
  const logEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sandbox) return;
    void sandbox.status().then(setStatus);
    const offStatus = sandbox.onStatus(setStatus);
    const offLog = sandbox.onProgress((line) => setLog((l) => [...l.slice(-200), line]));
    return () => { offStatus(); offLog(); };
  }, [sandbox]);

  useEffect(() => { logEnd.current?.scrollIntoView({ block: "nearest" }); }, [log]);
  useEffect(() => { if (status?.state === "running") onReady?.(); }, [status?.state, onReady]);

  if (!sandbox) return <p className="text-xs text-muted">The sandbox is set up from the desktop app.</p>;

  const run = async () => {
    setBusy(true);
    setResult(null);
    setLog([]);
    const r = await sandbox.setup();
    setResult(r);
    setStatus(await sandbox.status());
    setBusy(false);
  };
  const start = async () => { setBusy(true); setStatus(await sandbox.start()); setBusy(false); };

  const state = status?.state;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs">
        <span className={`h-2 w-2 rounded-full ${state === "running" ? "bg-emerald-500" : state === "stopped" ? "bg-amber-500" : "bg-border"}`} />
        <span className="text-text">Sandbox: {status ? STATE_TEXT[status.state] : "Checking…"}</span>
        {state !== "running" && state !== "unsupported" && (
          <span className="ml-auto flex gap-2">
            {state === "stopped" && (
              <button disabled={busy} onClick={start} className="px-3 py-1 rounded bg-surface2 text-text disabled:opacity-40">Start</button>
            )}
            <button disabled={busy || !status} onClick={run} className="px-3 py-1 rounded bg-accent/20 text-accent disabled:opacity-40">
              {busy ? "Setting up…" : state === "stopped" ? "Set up again" : "Set up sandbox"}
            </button>
          </span>
        )}
      </div>
      {status && state !== "running" && <p className="text-[11px] text-muted">{status.detail}</p>}
      {log.length > 0 && (
        <div className="max-h-40 overflow-y-auto rounded-lg border border-border/40 bg-canvas p-2 font-mono text-[10px] text-muted">
          {log.map((l, i) => <div key={i} className="whitespace-pre-wrap break-all">{l}</div>)}
          <div ref={logEnd} />
        </div>
      )}
      {result && result.status !== "ok" && (
        <p className={`text-xs ${result.status === "restart-required" ? "text-amber-400" : "text-yellow"}`}>{result.message}</p>
      )}
    </div>
  );
}

/** App-wide: when Code is switched on or opened and the sandbox is not running, start it
 * if it is set up, otherwise explain and offer setup. "Not now" keeps Code usable; runs
 * then ask before continuing read-only. */
export function SandboxGate() {
  const sandbox = desktop()?.sandbox;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!sandbox) return;
    const check = async () => {
      const s = await sandbox.status();
      if (s.state === "running" || s.state === "unsupported") return;
      if (s.state === "stopped") {
        const started = await sandbox.start();
        if (started.state === "running") return;
      }
      setOpen(true);
    };
    const handler = () => { void check(); };
    window.addEventListener("memex:sandbox-required", handler);
    return () => window.removeEventListener("memex:sandbox-required", handler);
  }, [sandbox]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Sandbox setup">
      <div className="w-full max-w-lg space-y-4 rounded-2xl border border-border/60 bg-canvas p-5 shadow-2xl">
        <SandboxExplainer />
        <SandboxSetup onReady={() => setOpen(false)} />
        <div className="flex justify-end">
          <button onClick={() => setOpen(false)} className="px-3 py-1.5 rounded text-xs text-muted hover:text-text">
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
