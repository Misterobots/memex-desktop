import { Jargon } from "../shared/Jargon";
import { useCallback, useEffect, useState } from "react";
import { API_ENGINE_ID, ROUTING_ROWS, type RoutingConfig } from "../../../electron/routing-config";
import { readGatewayModels } from "../layout/ModelPickerPopover";
import { desktop, type EngineDescriptor, type EngineModel, type GpuLane } from "../../lib/desktop";

type LaneResult = { ok: boolean; error?: string; lane?: GpuLane & { runtimeBaseUrl: string } };

export function GpuLanesSection() {
  const bridge = desktop();
  const [lanes, setLanes] = useState<GpuLane[]>([]);
  const [routing, setRouting] = useState<RoutingConfig | null>(null);
  const [engines, setEngines] = useState<EngineDescriptor[]>([]);
  const [models, setModels] = useState<Record<string, EngineModel[]>>({});
  const [roleEngines, setRoleEngines] = useState<Record<string, string>>({});
  // Models served through connected API providers; a role can run on one instead of a lane.
  const [apiModels, setApiModels] = useState<string[]>([]);
  const [runtimeHost, setRuntimeHost] = useState("http://127.0.0.1");
  const [modelToPull, setModelToPull] = useState("qwen3:14b");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    if (!bridge) return;
    const [laneRows, routeState, engineRows] = await Promise.all([
      bridge.gpuLanes.list(), bridge.routing.get(), bridge.engines.list(),
    ]);
    setLanes(laneRows);
    setRouting(routeState.routing);
    setEngines(engineRows);
    const catalogues = await Promise.all(engineRows.map(async (engine) => {
      try { return [engine.id, await bridge.engines.models(engine.id)] as const; }
      catch { return [engine.id, []] as const; }
    }));
    setModels(Object.fromEntries(catalogues));
    try { setApiModels((await readGatewayModels()).map((row) => row.id)); }
    catch { setApiModels([]); } // runtime unreachable: offer no API option rather than a stale one
  }, [bridge]);

  useEffect(() => { void refresh().catch((error) => setNotice(error instanceof Error ? error.message : "Could not read GPU lanes")); }, [refresh]);

  // While a start is in flight (a first start may download the multi-GB Ollama
  // image), re-read lane status so the download progress shows.
  const [startingUuid, setStartingUuid] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge || !startingUuid) return;
    const timer = setInterval(() => {
      bridge.gpuLanes.list().then(setLanes).catch(() => undefined);
    }, 1500);
    return () => clearInterval(timer);
  }, [bridge, startingUuid]);

  const startLane = async (uuid: string) => {
    if (!bridge) return;
    setBusy(uuid); setStartingUuid(uuid); setNotice("");
    try {
      const result = await bridge.gpuLanes.start(uuid, runtimeHost) as LaneResult;
      if (!result.ok) throw new Error(result.error ?? "Could not start lane");
      await refresh();
      setNotice(`${result.lane?.gpuName ?? "GPU lane"} is running and registered as ${result.lane?.engineId}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not start GPU lane");
    } finally { setBusy(null); setStartingUuid(null); }
  };

  const stopLane = async (uuid: string) => {
    if (!bridge) return;
    setBusy(uuid); setNotice("");
    try {
      const result = await bridge.gpuLanes.stop(uuid);
      if (!result.ok) throw new Error(result.error ?? "Could not stop lane");
      await refresh();
      setNotice("GPU lane stopped. Its model cache and routing entry were kept.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not stop GPU lane");
    } finally { setBusy(null); }
  };

  const updateRole = async (key: string, engineId: string, model: string) => {
    if (!bridge || !routing || !engineId || !model) return;
    setBusy(key); setNotice("");
    const next: RoutingConfig = {
      ...routing,
      routing: { ...routing.routing, [key]: { engine: engineId, model } },
    };
    try {
      const result = await bridge.routing.set(next);
      if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join("; ") || "Could not save role assignment");
      setRouting(result.routing);
      setRoleEngines((current) => { const next = { ...current }; delete next[key]; return next; });
      setNotice(`${key} now uses ${model} ${engineId === API_ENGINE_ID ? "through its API provider" : `on ${engineId}`}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not save role assignment");
    } finally { setBusy(null); }
  };

  const clearRole = async (key: string) => {
    if (!bridge || !routing) return;
    setBusy(key); setNotice("");
    const nextRouting = { ...routing.routing };
    delete nextRouting[key];
    try {
      const result = await bridge.routing.set({ ...routing, routing: nextRouting });
      if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join("; ") || "Could not clear role assignment");
      setRouting(result.routing);
      setRoleEngines((current) => { const next = { ...current }; delete next[key]; return next; });
      setNotice(`${key} is unassigned and will use the runtime default.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not clear role assignment");
    } finally { setBusy(null); }
  };

  const enableMultiModel = async () => {
    if (!bridge || !routing) return;
    setBusy("run-style"); setNotice("");
    try {
      const result = await bridge.routing.set({ ...routing, runStyle: "multi" });
      if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join("; ") || "Could not enable multi-model routing");
      setRouting(result.routing);
      setNotice("Multi-model routing is enabled. Role assignments can now select separate lanes.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not enable multi-model routing");
    } finally { setBusy(null); }
  };

  const pullModel = async (engineId: string) => {
    if (!bridge || !modelToPull.trim()) return;
    const jobId = `gpu-lane-pull-${engineId}-${Date.now()}`;
    setBusy(jobId); setNotice("");
    try {
      const result = await bridge.engines.pull({ id: engineId, model: modelToPull.trim(), jobId });
      if (!result.ok) throw new Error(result.error ?? "Model pull failed");
      await refresh();
      setNotice(`${modelToPull.trim()} is downloaded. Placements using the shared library can use it without another download.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Model pull failed");
    } finally { setBusy(null); }
  };

  if (!bridge?.gpuLanes) return null;
  const ollama = engines.filter((engine) => engine.kind === "ollama");
  const assignableRows = ROUTING_ROWS.filter((row) => row.role && row.perRoleBindable);

  return (
    <section id="settings-gpu-lanes" className="border border-border/60 rounded-xl overflow-hidden">
      <div className="px-4 py-2.5 bg-surface2/60 border-b border-border/40">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted"><Jargon term="gpuLanes">GPU lanes</Jargon></h3>
      </div>
      <div className="p-4 space-y-4">
        <p className="text-xs text-muted">
          Download models once, then choose which GPU runs each role. Start a placement for one GPU, or choose Both GPUs for models that need more memory. These placements share one model library. Starting a placement imports existing Memex downloads without removing the original volumes.
        </p>
        <label className="block text-[11px] text-muted">Host address the harness can use to reach this machine
          <input aria-label="GPU lane runtime host" value={runtimeHost} onChange={(event) => setRuntimeHost(event.target.value)}
            className="mt-1 w-full px-2 py-1.5 rounded-lg bg-canvas border border-border/60 text-xs text-text font-mono" />
        </label>
        <p className="text-[11px] text-muted">The lane’s allocated port is added automatically. A harness in Docker may need `http://host.docker.internal`; use it only when that runtime can reach the published host port.</p>
        <p className="text-[11px] text-muted">A single-GPU placement uses only that card. Both GPUs lets Ollama use the combined cards and choose how to split the model. Placements share GPU memory with other running applications; use Stop lane to free a placement before switching to an overlapping one.</p>

        {lanes.length === 0 && <p className="text-xs text-muted">No NVIDIA GPU with a stable UUID was found, or NVIDIA tooling is unavailable.</p>}
        <div className="space-y-2">
          {lanes.map((lane) => (
            <div key={lane.gpuUuid} className="rounded-lg border border-border/50 bg-canvas/40 p-3 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-text">{lane.gpuName}</div>
                  <div className="text-[10px] text-muted font-mono break-all">{lane.gpuUuids?.join(" + ") ?? lane.gpuUuid}</div>
                  <div className="text-[11px] text-muted">
                    {lane.memoryUsedGb === undefined ? "VRAM use unknown" : `${lane.memoryUsedGb.toFixed(1)} / ${lane.vramGb.toFixed(1)} GB VRAM`}
                    {lane.utilizationPercent === undefined ? " · utilization unknown" : ` · ${lane.utilizationPercent}% GPU`}
                  </div>
                  <div className="text-[11px] text-muted">{lane.state}{lane.enforcedGpuUuid ? ` · pinned to ${lane.enforcedGpuUuid}` : ""}</div>
                  {lane.progress && <div aria-live="polite" aria-label={`Progress for ${lane.gpuName}`} className="text-[11px] text-accent">{lane.progress.text}</div>}
                  {lane.error && <div role="alert" className="text-[11px] text-red-400">{lane.error}</div>}
                </div>
                {lane.state === "running" ? (
                  <button type="button" disabled={busy !== null} onClick={() => void stopLane(lane.gpuUuid)}
                    className="px-2.5 py-1 rounded-md border border-border/60 text-xs text-text disabled:opacity-50">
                    {busy === lane.gpuUuid ? "Stopping…" : "Stop lane"}
                  </button>
                ) : (
                  <button type="button" disabled={busy !== null || lane.state === "unavailable" || !runtimeHost.trim()}
                    onClick={() => void startLane(lane.gpuUuid)}
                    className="px-2.5 py-1 rounded-md bg-accent text-xs text-black disabled:opacity-50">
                    {busy === lane.gpuUuid ? "Starting…" : lane.gpuUuid === "all" ? "Start both GPUs" : "Start pinned lane"}
                  </button>
                )}
              </div>
              {lane.state === "running" && (
                <div className="flex items-center gap-2">
                  <input aria-label={`Model to pull for ${lane.gpuName}`} value={modelToPull} onChange={(event) => setModelToPull(event.target.value)}
                    placeholder="qwen3:14b" className="min-w-0 flex-1 px-2 py-1 rounded-md bg-canvas border border-border/60 text-xs font-mono text-text" />
                  <button type="button" disabled={busy !== null || !modelToPull.trim()} onClick={() => void pullModel(lane.engineId)}
                    className="px-2.5 py-1 rounded-md border border-border/60 text-xs text-text disabled:opacity-50">Pull model</button>
                  <span className="text-[10px] text-muted">{lane.sharedModels ? "Shared library · " : "Legacy library · "}{(models[lane.engineId] ?? []).map((model) => model.model).join(", ") || "no models"}</span>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="border-t border-border/50 pt-3 space-y-2">
          <div className="text-sm font-medium text-text">Role assignments</div>
          {routing?.runStyle === "single" ? (
            <div className="space-y-2">
              <p className="text-xs text-muted">This profile is in one-pinned-model mode, so per-role lanes are intentionally ignored. Change run style to Multi-model before assigning roles.</p>
              <button type="button" disabled={busy !== null} onClick={() => void enableMultiModel()} className="px-2.5 py-1 rounded-md border border-border/60 text-xs text-text disabled:opacity-50">Enable multi-model role routing</button>
            </div>
          ) : assignableRows.map((row) => {
            const assigned = routing?.routing[row.key];
            const currentEngine = roleEngines[row.key] ?? assigned?.engine ?? "";
            const sharedPlacement = engines.some((engine) => engine.id === currentEngine && engine.managedGpuLane);
            const candidates = currentEngine === API_ENGINE_ID
              ? apiModels.map((model) => ({ model }))
              : sharedPlacement
                ? [...new Map(engines.filter((engine) => engine.managedGpuLane).flatMap((engine) => models[engine.id] ?? []).map((model) => [model.model, model])).values()]
                : (models[currentEngine] ?? []);
            return (
              <div key={row.key} className="grid grid-cols-[minmax(100px,1fr)_minmax(120px,1.2fr)_minmax(130px,1.4fr)_auto] items-center gap-2">
                <span className="text-xs text-text">{row.label}</span>
                <select aria-label={`${row.label} engine`} value={currentEngine} disabled={busy !== null}
                  onChange={(event) => {
                    const nextEngine = event.target.value;
                    if (!nextEngine) { void clearRole(row.key); return; }
                    setRoleEngines((current) => ({ ...current, [row.key]: nextEngine }));
                    const nextCandidates = engines.some((engine) => engine.id === nextEngine && engine.managedGpuLane)
                      ? engines.filter((engine) => engine.managedGpuLane).flatMap((engine) => models[engine.id] ?? [])
                      : models[nextEngine] ?? [];
                    const firstModel = nextEngine === API_ENGINE_ID ? apiModels[0]
                      : nextCandidates.some((model) => model.model === assigned?.model) ? assigned?.model : (models[nextEngine] ?? [])[0]?.model;
                    if (nextEngine && firstModel) void updateRole(row.key, nextEngine, firstModel);
                  }}
                  className="min-w-0 px-2 py-1 rounded-md bg-canvas border border-border/60 text-xs text-text">
                  <option value="">Unassigned</option>
                  {ollama.map((engine) => <option key={engine.id} value={engine.id}>
                    {engine.managedGpuLane && engine.gpuUuid
                      ? `${engine.label ?? engine.id} — ${engine.gpuUuid}`
                      : engine.label ?? engine.id}
                  </option>)}
                  {(apiModels.length > 0 || currentEngine === API_ENGINE_ID) && <option value={API_ENGINE_ID}>API provider</option>}
                </select>
                <select aria-label={`${row.label} model`} value={assigned?.model ?? ""} disabled={busy !== null || !currentEngine}
                  onChange={(event) => void updateRole(row.key, currentEngine, event.target.value)}
                  className="min-w-0 px-2 py-1 rounded-md bg-canvas border border-border/60 text-xs font-mono text-text">
                  <option value="">Choose model</option>
                  {assigned?.model && !candidates.some((model) => model.model === assigned.model) && <option value={assigned.model}>{assigned.model} (not listed)</option>}
                  {candidates.map((model) => <option key={model.model} value={model.model}>{model.model}</option>)}
                </select>
                {assigned && <button type="button" disabled={busy !== null} onClick={() => void clearRole(row.key)} className="text-[10px] text-muted hover:text-text disabled:opacity-50">Clear</button>}
                {currentEngine && currentEngine !== API_ENGINE_ID && !(models[currentEngine]?.length) && (
                  <span className="col-span-full text-[11px] text-muted">
                    {candidates.length ? "Start this placement to use the shared model library. Assignments can be saved now." : "No downloaded models are listed. Download a model once in Add or import a model, then refresh."}
                  </span>
                )}
              </div>
            );
          })}
          {routing?.runStyle === "multi" && <p className="text-[11px] text-muted">Explicit assignments travel as role→engine→model, and managed GPU lanes include the selected UUID. A role set to API provider runs on that model through its connected provider key. Unassigned roles keep runtime defaults.</p>}
        </div>

        {notice && <p role="status" className="text-xs text-accent">{notice}</p>}
        <button type="button" onClick={() => void refresh()} disabled={busy !== null} className="text-[11px] text-muted hover:text-text disabled:opacity-50">Refresh GPU lane status</button>
      </div>
    </section>
  );
}
