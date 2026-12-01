import { useEffect, useState } from "react";
import { desktop, type RuntimeProfile } from "../../lib/desktop";
import { getExternalMcpStatus, type ExternalMcpServerStatus } from "../../lib/mcp-api";

type Server = NonNullable<RuntimeProfile["externalMcpServers"]>[number];
type ServerInput = Server & { env?: Record<string, string>; headers?: Record<string, string> };
const inputClass = "w-full rounded-lg border border-border/60 bg-canvas px-3 py-2 text-xs text-text placeholder:text-faint";

export function ExternalMcpServers() {
  const bridge = desktop();
  const [servers, setServers] = useState<Server[]>([]);
  const [status, setStatus] = useState<ExternalMcpServerStatus[] | null>(null);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("[]");
  const [transport, setTransport] = useState<Server["transport"]>("stdio");
  const [url, setUrl] = useState("");
  const [env, setEnv] = useState("");
  const [headers, setHeaders] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [runtimeState, setRuntimeState] = useState("");

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    void bridge.config.getActive().then(profile => setServers(profile.externalMcpServers ?? [])).catch(() => setError("Could not read the active profile."));
    const refreshRuntimeState = async () => {
      try {
        const current = await bridge.harness.status();
        if (!active) return;
        setRuntimeState(current.state);
        if (current.state === "starting") pollTimer = setTimeout(() => void refreshRuntimeState(), 1000);
      } catch {
        if (active) setRuntimeState("unknown");
      }
    };
    void refreshRuntimeState();
    return () => {
      active = false;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [bridge]);

  if (!bridge) return <p className="text-xs text-muted">External MCP server setup is available in Memex Desktop.</p>;

  const save = async (next: ServerInput[]): Promise<boolean> => {
    setBusy(true); setError("");
    try {
      const result = await bridge.harness.setExternalMcpServers(next);
      setServers(result.servers); setStatus(null); setRuntimeState(result.status.state);
      if (result.status.state === "unavailable") setError(result.status.error || "The managed runtime could not restart.");
      return result.status.state !== "unavailable";
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save MCP servers."); }
    finally { setBusy(false); }
    return false;
  };

  const add = async () => {
    const parseMap = (value: string, label: string): Record<string, string> | undefined => {
      if (!value.trim()) return undefined;
      try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some(v => typeof v !== "string")) throw new Error();
        return parsed as Record<string, string>;
      } catch { throw new Error(`${label} must be a JSON object with string values.`); }
    };
    let parsedArgs: unknown = [];
    let parsedEnv: Record<string, string> | undefined;
    let parsedHeaders: Record<string, string> | undefined;
    try {
      if (transport === "stdio") {
        parsedArgs = JSON.parse(args);
        if (!Array.isArray(parsedArgs) || parsedArgs.some(v => typeof v !== "string")) throw new Error("Arguments must be a JSON array of strings.");
        parsedEnv = parseMap(env, "Environment variables");
      } else parsedHeaders = parseMap(headers, "Headers");
    } catch (e) { setError(e instanceof Error ? e.message : "Invalid server options."); return; }
    const id = (name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || `server-${Date.now()}`);
    if (servers.some(server => server.id === id)) { setError("A server with this name already exists."); return; }
    const next = [...servers, { id, name: name.trim(), transport,
      ...(transport === "stdio" ? { command: command.trim(), args: parsedArgs as string[], ...(parsedEnv ? { env: parsedEnv } : {}) } : { url: url.trim(), ...(parsedHeaders ? { headers: parsedHeaders } : {}) }),
      enabled: true }];
    if (await save(next)) { setName(""); setCommand(""); setArgs("[]"); setUrl(""); setEnv(""); setHeaders(""); }
  };

  const check = async () => {
    setBusy(true); setError("");
    try {
      const result = await getExternalMcpStatus();
      if ("error" in result) { setStatus(null); setError(result.error); }
      else { setStatus(result.servers); setRuntimeState("ready"); }
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : "MCP status request failed.");
    } finally { setBusy(false); }
  };

  return <div className="space-y-4">
    <div className="space-y-1">
      <p className="text-xs text-muted">Connect local MCP tool servers to the agent runtime. Memex launches the executable directly with the arguments you provide; it does not run a shell command.</p>
      <p className="text-xs text-muted">Requires the managed local runtime ({runtimeState || "checking…"}). Saving changes restarts that runtime.</p>
      <p className="text-[11px] text-yellow">PocketPal can call these tools through the paired mobile bridge. MCP tools without a server readOnlyHint require an explicit approve-once confirmation on the phone. Read-only hints come from the configured server, so connect only a server you trust.</p>
    </div>
    {servers.length > 0 && <div className="space-y-2">
      {servers.map(server => {
        const state = status?.find(row => row.id === server.id);
        return <div key={server.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border/50 bg-surface2/20 p-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm text-text">{server.name}</div>
            <div className="truncate font-mono text-[10px] text-muted">{server.transport === "stdio" ? `${server.command} ${(server.args ?? []).join(" ")}` : server.url}</div>
            <div className="mt-1 text-[10px] text-muted">{!server.enabled ? "Disabled" : state?.connected ? `Connected · ${state.toolCount} tools` : state?.error || (state ? "Not connected" : "Connection not checked")}</div>
          </div>
          <button disabled={busy} onClick={() => void save(servers.map(s => s.id === server.id ? { ...s, enabled: !s.enabled } : s))} className="rounded border border-border/60 px-2 py-1 text-xs text-text">{server.enabled ? "Disable" : "Enable"}</button>
          <button disabled={busy} onClick={() => void save(servers.filter(s => s.id !== server.id))} className="rounded border border-border/60 px-2 py-1 text-xs text-muted">Remove</button>
        </div>;
      })}
      <button disabled={busy} onClick={() => void check()} className="rounded-lg border border-border/60 px-3 py-2 text-xs text-text disabled:opacity-50">Check connections</button>
    </div>}
    <div className="grid gap-2 sm:grid-cols-2">
      <input aria-label="MCP server name" className={inputClass} value={name} onChange={e => setName(e.target.value)} placeholder="Server name (e.g. REA)" />
      <select aria-label="MCP transport" className={inputClass} value={transport} onChange={e => setTransport(e.target.value as Server["transport"])}><option value="stdio">Local process (stdio)</option><option value="streamable-http">HTTP endpoint</option></select>
      {transport === "stdio" ? <>
        <input aria-label="MCP executable" className={`${inputClass} sm:col-span-2`} value={command} onChange={e => setCommand(e.target.value)} placeholder="Executable (e.g. npx)" />
        <input aria-label="MCP arguments as JSON" className={`${inputClass} sm:col-span-2`} value={args} onChange={e => setArgs(e.target.value)} placeholder={'Arguments as JSON, e.g. ["-y", "rea-agents", "mcp"]'} />
        <input type="password" aria-label="MCP environment variables JSON" className={`${inputClass} sm:col-span-2`} value={env} onChange={e => setEnv(e.target.value)} placeholder={'Optional environment variables as JSON, e.g. {"TOKEN":"…"}'} autoComplete="off" />
      </> : <>
        <input aria-label="MCP HTTP endpoint" className={`${inputClass} sm:col-span-2`} value={url} onChange={e => setUrl(e.target.value)} placeholder="Streamable HTTP endpoint (https://…)" />
        <input type="password" aria-label="MCP HTTP headers JSON" className={`${inputClass} sm:col-span-2`} value={headers} onChange={e => setHeaders(e.target.value)} placeholder={'Optional HTTP headers as JSON, e.g. {"Authorization":"Bearer …"}'} autoComplete="off" />
      </>}
    </div>
    <button disabled={busy || !name.trim() || (transport === "stdio" ? !command.trim() : !url.trim())} onClick={() => void add()} className="rounded-lg bg-accent px-3 py-2 text-xs font-medium text-white disabled:opacity-50">{busy ? "Applying…" : "Add MCP server"}</button>
    {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    <p className="text-[10px] text-muted">Each server can expose tools that read data or perform actions. Review the server and approve tool calls before they run. Only add servers you trust. Environment values and HTTP headers are encrypted with OS secure storage; avoid putting credentials in command arguments.</p>
  </div>;
}
