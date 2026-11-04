import { useState } from "react";
import { apiFetch } from "../../lib/api-fetch";
import { getAgentRuntime } from "../../lib/runtime-urls";

type Worker = { worker_id: string; task: string; state: string; phase?: string };
export function CoordinatorRecovery({ coordinationId, sessionId }: { coordinationId: string; sessionId: string }) {
  const [workers, setWorkers] = useState<Worker[] | null>(null);
  const [actions, setActions] = useState<Array<{ id: string; tool_name: string; status: string; arguments: unknown }>>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const uncertain = workers?.filter(w => w.phase !== "verification" && !["pending", "completed"].includes(w.state)) ?? [];
  async function inspect() {
    setBusy(true); setError("");
    try {
      const response = await apiFetch(`${getAgentRuntime()}/api/v1/coordinator/recovery/${encodeURIComponent(coordinationId)}?session_id=${encodeURIComponent(sessionId)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "Recovery is unavailable");
      setWorkers(data.workers); setActions(data.actions ?? []); setSelected([]);
    } catch (error) { setError(String(error)); } finally { setBusy(false); }
  }
  return <div className="my-2 text-sm">
    <button disabled={busy} onClick={inspect} className="rounded border border-border px-3 py-1">{busy ? "Checking recovery…" : "Resume interrupted run"}</button>
    {error && <p role="alert">{error}</p>}
    {workers && <div className="mt-2 space-y-2">
      <p>{workers.filter(w => w.state === "completed").length} completed worker results will be retained. Verification will run again.</p>
      {uncertain.length > 0 && <p>These workers were interrupted or failed. Their commands may have changed files. Review the workspace before authorizing their tasks to run again.</p>}
      {actions.length > 0 && <details><summary>Recorded tool actions — review before replay</summary>{actions.map(action => <div key={action.id}><p>{action.tool_name}: {action.status}</p><pre className="max-h-40 overflow-auto whitespace-pre-wrap">{JSON.stringify(action.arguments, null, 2)}</pre></div>)}</details>}
      {uncertain.map(w => <label key={w.worker_id} className="block"><input type="checkbox" checked={selected.includes(w.worker_id)} onChange={e => setSelected(ids => e.target.checked ? [...ids, w.worker_id] : ids.filter(id => id !== w.worker_id))} /> Authorize replay: {w.task}</label>)}
      <button disabled={selected.length !== uncertain.length} onClick={() => window.dispatchEvent(new CustomEvent("chat:coordinator-resume", { detail: { sessionId, coordination_id: coordinationId, replay_worker_ids: selected } }))} className="rounded border border-border px-3 py-1 disabled:opacity-50">Prepare resume in composer</button>
    </div>}
  </div>;
}
