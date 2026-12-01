import { useCallback, useEffect, useState } from "react";
import { desktop } from "../../lib/desktop";
import { codeAvailable, useStore } from "../../lib/store";
import { resolveRoute } from "../../../electron/routing-config";
import type { DecompAgentKind, DecompCommandResult, DecompStatus } from "../../../electron/decomp";
import { TerminalPane } from "../dev/TerminalPane";

const PROVIDERS = [{ id: "claude", name: "Claude Code" }, { id: "codex", name: "Codex" }, { id: "antigravity", name: "Antigravity" }] as const;
const button = "rounded-lg border border-border/60 px-3 py-2 text-xs text-text hover:bg-surface2 disabled:opacity-40";
type Preview = { model: string; engine: string; baseUrl: string; slot: string };

export function DecompConnect() {
  const bridge = desktop();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [routeError, setRouteError] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<DecompCommandResult | null>(null);
  const [status, setStatus] = useState<DecompStatus | null>(null);
  const [job, setJob] = useState<string | null>(null);
  const [login, setLogin] = useState<{ id: string; name: string; command: string } | null>(null);

  const previewRoute = useCallback(async () => {
    if (!bridge?.routing?.get) return;
    try {
      const state = await bridge.routing.get();
      if (state.errors.length) throw new Error(state.errors[0]!.message);
      const route = resolveRoute(state.routing, "code");
      const engine = route.target && state.routing.engines[route.target.engine];
      if (!route.target || !engine) throw new Error("Assign an Ollama or llama.cpp model in Settings → Model routing first.");
      setPreview({ model: route.target.model, engine: engine.label || route.target.engine, baseUrl: engine.baseUrl, slot: route.slot! });
      setRouteError("");
    } catch (error) { setPreview(null); setRouteError(error instanceof Error ? error.message : "Could not read the model assignment."); }
  }, [bridge]);
  useEffect(() => {
    void previewRoute();
    window.addEventListener("focus", previewRoute);
    const offRouting = bridge?.routing?.onChange?.(() => void previewRoute());
    const offProfile = bridge?.config?.onChange?.(() => void previewRoute());
    return () => { window.removeEventListener("focus", previewRoute); offRouting?.(); offProfile?.(); };
  }, [previewRoute, bridge]);

  const refresh = useCallback(async () => {
    if (!bridge) return;
    const next = await bridge.decomp.status();
    setStatus(next);
    if (next.status !== "ok") setMessage(next);
    await previewRoute();
  }, [bridge, previewRoute]);
  const act = async (label: string, action: () => Promise<DecompCommandResult | void>) => {
    setBusy(label); setMessage(null);
    try { const result = await action(); if (result) setMessage(result.status === "missing" && !result.output ? { ...result, output: "Decomp isn't installed. Open its setup pane to install it." } : result); }
    catch { setMessage({ status: "error", output: "Could not reach Decomp. Open its setup pane or retry." }); }
    finally { setBusy(""); }
  };
  useEffect(() => {
    if (!job || !bridge) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await bridge.decomp.installJob(job);
        if (!active) return;
        setMessage(result);
        if (result.finished || result.status !== "ok") { setJob(null); await refresh(); }
        else timer = setTimeout(poll, 2000);
      } catch { if (active) { setJob(null); setMessage({ status: "error", output: "Installation status could not be checked. Refresh status to retry." }); } }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [job, bridge, refresh]);

  if (!bridge) return <p className="text-xs text-muted">Available in the desktop app.</p>;
  const disabled = !!busy || !!job || !!login;
  const saved = status?.savedModel;
  const rootUrl = (value: string) => value.replace(/\/+$/, "").replace(/\/v1$/, "");
  const changed = !!saved && !!preview && (saved.model !== preview.model || rootUrl(saved.baseUrl) !== rootUrl(preview.baseUrl));
  const openSetup = () => {
    const store = useStore.getState();
    if (!codeAvailable(store)) {
      setMessage({ status: "error", output: "Enable the Code workspace in Settings to open Decomp's guided setup." });
      return;
    }
    const existing = store.sidePanelTabs.find((tab) => tab.type === "decomp");
    const id = existing?.id ?? `tab-decomp-${Date.now()}`;
    if (!existing) store.setSidePanelTabs([...store.sidePanelTabs, { id, type: "decomp", title: "decomp.wtf" }]);
    store.setActiveSideTabId(id);
    store.setActiveTab("dev");
  };
  const signIn = (id: DecompAgentKind, name: string) => act("Opening sign-in…", async () => {
    const command = await bridge.decomp.loginCommand(id);
    setLogin({ id: `decomp-signin-${id}-${Date.now()}`, name, command });
  });

  return <div className="space-y-4 text-xs">
    <p className="text-muted">Run Decomp with a local model or a provider account. Choose the saved model or signed-in agent when adding agents to a Decomp project.</p>
    <div className="flex flex-wrap gap-2">
      <button className={button} disabled={disabled} onClick={() => void act("Refreshing…", refresh)}>Refresh status</button>
      <button className={button} disabled={disabled} onClick={() => void act("Opening Decomp…", () => bridge.decomp.open())}>Open Decomp in browser</button>
      <button className={button} disabled={disabled} onClick={openSetup}>Open Decomp setup</button>
    </div>
    <p className="text-muted">Refresh starts Decomp if needed and checks agents in its execution environment.</p>
    <section aria-label="Local model" className="space-y-2 rounded-lg border border-border/60 p-3">
      <h4 className="text-sm font-medium text-text">Local model</h4>
      {preview ? <div className="break-words text-muted"><p className="font-mono text-text">{preview.model}</p><p>{preview.engine} · {preview.slot === "code" ? "Code assignment" : "Default assignment"}</p></div>
        : <p className="text-muted">{routeError || "Loading the model assignment…"}</p>}
      {saved && <p className={changed ? "text-yellow" : "text-muted"}>Saved in Decomp: <span className="font-mono break-all">{saved.model}</span>. {changed ? "Memex's assignment has changed. Save the current model to update Decomp." : "New Decomp agents can use this model."}</p>}
      <p className="text-muted">Save the current assignment, then choose <b>Memex Desktop</b> when adding an API agent in Decomp. Save again after changing the assignment; existing sessions keep their model.</p>
      <button className={button} disabled={disabled || !preview} onClick={() => void act("Saving model…", async () => {
        const result = await bridge.decomp.useMemexModel();
        if (result.status === "ok") await refresh();
        return result;
      })}>Save current model to Decomp</button>
    </section>
    <section aria-label="Provider accounts" className="space-y-3 rounded-lg border border-border/60 p-3">
      <h4 className="text-sm font-medium text-text">Provider accounts</h4>
      <p className="text-muted">Install and sign in here, in the same environment Decomp uses. Each provider keeps its credentials in its own CLI account store.</p>
      {PROVIDERS.map((provider) => {
        const agent = status?.agents?.find((entry) => entry.id === provider.id);
        const account = !agent ? "Status not checked" : !agent.installed ? "Agent not installed" : agent.authenticated === true ? "Signed in" : agent.authenticated === false ? "Sign-in required" : "Installed · sign-in status unavailable";
        return <div key={provider.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-2">
          <div><p className="text-text">{provider.name}</p><p className="text-muted">{account}</p></div>
          {agent?.installed ? <button className={button} disabled={disabled} onClick={() => void signIn(provider.id, provider.name)}>{agent.authenticated ? "Manage sign-in" : "Sign in"}</button>
            : <button className={button} disabled={disabled || !agent} onClick={() => void act(`Installing ${provider.name}…`, async () => {
              const result = await bridge.decomp.installAgent(provider.id);
              if (result.job) setJob(result.job);
              return result;
            })}>Install {provider.name}</button>}
        </div>;
      })}
      <p className="text-muted">Antigravity confirms sign-in interactively. Refresh checks installation; its account status remains unverified here.</p>
    </section>
    {login && <section aria-label={`${login.name} account sign-in`} className="space-y-2">
      <p className="text-text">Complete {login.name} sign-in below. Open the provider's authorization link if prompted.</p>
      <TerminalPane id={login.id} initialCommand={login.command} stopOnUnmount className="h-80 rounded-lg border border-border" />
      <button className={button} onClick={() => { setLogin(null); void act("Checking sign-in…", refresh); }}>Close sign-in and refresh</button>
    </section>}
    {busy && <p role="status" className="text-muted">{busy}</p>}
    {message && <div role={message.status === "error" ? "alert" : "status"} className={message.status === "ok" ? "text-muted" : "text-yellow"}>
      <p className="whitespace-pre-wrap break-words">{message.output}</p>
      {message.status === "missing" && <button className={button} onClick={openSetup}>Set up Decomp</button>}
    </div>}
    <details className="text-muted"><summary className="cursor-pointer">Advanced: connect agents outside Decomp</summary>
      <p className="my-2">Give existing terminal agents access to Decomp's tools. Account setup for Decomp's own project agents is above.</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={disabled} onClick={() => void act("Checking connections…", () => bridge.decomp.connect(true))}>Check status</button>
        <button className={button} disabled={disabled} onClick={() => void act("Connecting agents…", () => bridge.decomp.connect(false))}>Connect agents</button>
      </div>
    </details>
  </div>;
}
