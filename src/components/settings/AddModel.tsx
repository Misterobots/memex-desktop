import { useEffect, useRef, useState } from "react";
import { desktop, type EngineDescriptor, type ModelTransferProgress, type PickedModelFile } from "../../lib/desktop";
import { hostLabel } from "../../lib/model-location";

type Mode = "pull" | "import";
type Phase = "idle" | "working" | "done" | "failed";

const gb = (bytes?: number) => (bytes ? `${(bytes / 1e9).toFixed(1)} GB` : "");

/**
 * Add a model to an Ollama engine: pull a tag from the registry, or import a GGUF /
 * Modelfile from disk. Used by both the picker and Settings.
 *
 * Only Ollama lanes are offered — a llama.cpp lane is launched pinned to one GGUF and
 * cannot take another at runtime. The lane is sent by id; main looks the address up in
 * the routing table, and a picked file never leaves main (only a token does).
 */
export function AddModel({ onDone, compact = false }: { onDone?: () => void; compact?: boolean }) {
  const bridge = desktop();
  const [lanes, setLanes] = useState<EngineDescriptor[]>([]);
  const [lanesRead, setLanesRead] = useState(false);
  const [laneId, setLaneId] = useState("");
  const [mode, setMode] = useState<Mode>("pull");
  const [tag, setTag] = useState("");
  const [file, setFile] = useState<PickedModelFile | null>(null);
  const [name, setName] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState<ModelTransferProgress | null>(null);
  const [message, setMessage] = useState("");
  const jobRef = useRef("");

  useEffect(() => {
    let alive = true;
    void (bridge?.engines?.list?.() ?? Promise.resolve([])).then(async (all) => {
      if (!alive) return;
      const ollama = all.filter((l) => l.kind === "ollama");
      setLanes(ollama);
      setLanesRead(true);
      // Reachability is independent of library contents: an empty engine must
      // still be selectable for its first download. Main applies host policy.
      const snapshot = await bridge?.engines?.status?.(true).catch(() => null);
      if (!alive) return;
      const live = ollama.find((l) => snapshot?.engines.some((e) => e.id === l.id && e.allowed && e.reachable));
      setLaneId((current) => current || live?.id || ollama[0]?.id || "");
    }).catch(() => { if (alive) setLanesRead(true); });
    const off = bridge?.engines?.onProgress?.((p) => { if (p.jobId === jobRef.current) setProgress(p); });
    return () => { alive = false; off?.(); };
  }, [bridge]);

  if (!bridge?.engines?.pull) {
    return <p className="text-xs text-muted">Adding models needs the desktop app.</p>;
  }
  if (lanesRead && lanes.length === 0) {
    return (
      <p className="text-xs text-muted">
        No Ollama engine is set up. Run “Set up Local LLMs…” in Settings first — models can only be added to an Ollama engine.
      </p>
    );
  }

  const busy = phase === "working";
  const lane = lanes.find((l) => l.id === laneId);
  const canRun = !!lane && !busy && (mode === "pull" ? tag.trim().length > 0 : !!file && name.trim().length > 0);

  const run = async () => {
    if (!lane) return;
    jobRef.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setPhase("working"); setProgress(null); setMessage("");
    try {
      const result = mode === "pull"
        ? await bridge.engines.pull({ id: lane.id, model: tag.trim(), jobId: jobRef.current })
        : await bridge.engines.importModel({ id: lane.id, token: file!.token, name: name.trim(), jobId: jobRef.current });
      if (result.ok) {
        const dropped = (result as { unsupported?: string[] }).unsupported ?? [];
        const skipped = dropped.length ? ` Not carried over from the Modelfile: ${dropped.join(", ")}.` : "";
        setPhase("done");
        setMessage(`${mode === "pull" ? tag.trim() : name.trim()} is now on ${lane.label ?? lane.id}.${skipped}`);
        setTag(""); setFile(null); setName("");
        onDone?.();
      } else {
        setPhase("failed");
        setMessage(result.error ?? "That did not work.");
      }
    } catch (error) {
      setPhase("failed");
      setMessage(`Could not ${mode === "pull" ? "download" : "import"} on ${lane.label ?? lane.id} (${lane.baseUrl}): ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const choose = async () => {
    const picked = await bridge.engines.pickModelFile();
    if (!picked) return;
    setFile(picked);
    setName((current) => current || picked.suggestedName);
    setPhase("idle"); setMessage("");
  };

  const percent = progress?.total ? Math.min(100, Math.round(((progress.completed ?? 0) / progress.total) * 100)) : null;
  const field = "w-full px-3 py-1.5 text-xs bg-surface2 rounded-lg border border-border/60 text-text focus:outline-none focus:ring-1 focus:ring-accent/60 placeholder-muted";

  return (
    <div className="space-y-2">
      <div className="flex gap-1">
        {(["pull", "import"] as const).map((m) => (
          <button
            key={m}
            disabled={busy}
            onClick={() => { setMode(m); setPhase("idle"); setMessage(""); }}
            className={`px-2.5 py-1 rounded-md text-xs border transition-colors ${mode === m ? "border-accent/50 bg-accent/10 text-accent" : "border-border/40 text-muted hover:text-text"}`}
          >{m === "pull" ? "Download by name" : "Import a file"}</button>
        ))}
      </div>

      {lanes.length > 1 && (
        <label className="block text-[11px] text-muted">
          Add to
          <select value={laneId} disabled={busy} onChange={(e) => setLaneId(e.target.value)} className={`${field} mt-0.5`}>
            {lanes.map((l) => <option key={l.id} value={l.id}>{l.label ?? l.id} — {hostLabel(l.baseUrl)}</option>)}
          </select>
        </label>
      )}
      {lane && lanes.length === 1 && (
        <p className="text-[11px] text-muted">Goes to {lane.label ?? lane.id} on {hostLabel(lane.baseUrl)}.</p>
      )}

      {mode === "pull" ? (
        <input
          value={tag} disabled={busy} onChange={(e) => setTag(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && canRun) void run(); }}
          placeholder="Model tag, e.g. qwen3:8b" className={field} aria-label="Model tag"
        />
      ) : (
        <div className="space-y-1.5">
          <button
            disabled={busy} onClick={() => void choose()}
            className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-xs hover:bg-surface2/80 disabled:opacity-50"
          >{file ? "Choose a different file…" : "Choose a .gguf or Modelfile…"}</button>
          {file && <p className="text-[11px] text-muted font-mono truncate" title={file.fileName}>{file.fileName} · {file.kind === "gguf" ? "GGUF weights" : "Modelfile"}</p>}
          {file && (
            <input
              value={name} disabled={busy} onChange={(e) => setName(e.target.value)}
              placeholder="Name to give the model" className={field} aria-label="Model name"
            />
          )}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          disabled={!canRun} onClick={() => void run()}
          className="px-3 py-1.5 rounded-lg bg-accent/15 hover:bg-accent/25 border border-accent/30 text-xs font-medium text-text disabled:opacity-50"
        >{busy ? "Working…" : mode === "pull" ? "Download" : "Import"}</button>
        {!compact && <span className="text-[11px] text-muted">{mode === "pull" ? "Large models can take a while." : "The file is copied into the engine, so it needs free disk space on that machine."}</span>}
      </div>

      {busy && (
        <div role="status" className="space-y-1">
          <div className="text-[11px] text-muted">
            {progress?.status || "Starting…"}{percent !== null ? ` · ${percent}%` : ""}{progress?.total ? ` (${gb(progress.completed)} of ${gb(progress.total)})` : ""}
          </div>
          {percent !== null && (
            <div className="h-1 rounded bg-surface2 overflow-hidden"><div className="h-full bg-accent" style={{ width: `${percent}%` }} /></div>
          )}
        </div>
      )}
      {phase === "done" && <p role="status" className="text-[11px] text-emerald-400">{message}</p>}
      {phase === "failed" && <p role="alert" className="text-[11px] text-red-400">{message}</p>}
    </div>
  );
}
