import { useShallow } from "zustand/react/shallow";
import { useCallback, useEffect, useState } from "react";
import { desktop }    from "../../lib/desktop";
import { runRoleModels, runRoleRoutes, streamChat } from "../../lib/sse-stream";
import { useStore }   from "../../lib/store";
import { modelsForArena } from "../../lib/model-arena";
import { MODE_FLAGS, MODE_LABELS, modeLabel, type MemexMode } from "../../types/memex";
import type { EvalCase, EvalResult } from "../../types/memex";

const MODES: MemexMode[] = ["chat", "swarm", "research", "design", "think", "plan"];

// ---------------------------------------------------------------------------
// Empty form defaults
// ---------------------------------------------------------------------------
const EMPTY: Omit<EvalCase, "id" | "createdAt"> = {
  name:          "",
  input:         "",
  mode:          "chat",
  model:         "qwen3.8:27b",
  models:        ["qwen3.8:27b"],
  expectedNotes: "",
  rubric:        "",
  workspaceRoot: "",
};

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label className="text-[11px] font-medium text-muted uppercase tracking-wide">{label}</label>
      {children}
    </div>
  );
}

function TextInput({ value, onChange, placeholder, mono = false }: {
  value: string; onChange: (v: string) => void;
  placeholder?: string; mono?: boolean;
}) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={`w-full px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm text-text
        focus:outline-none focus:ring-1 focus:ring-accent/60
        ${mono ? "font-mono" : ""}`}
    />
  );
}

function TextArea({ value, onChange, placeholder, rows = 3 }: {
  value: string; onChange: (v: string) => void;
  placeholder?: string; rows?: number;
}) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      className="w-full px-3 py-2 rounded-lg bg-surface2 border border-border/60 text-sm text-text
        focus:outline-none focus:ring-1 focus:ring-accent/60 resize-none font-mono"
    />
  );
}

function ScorePips({ score, onChange }: { score?: number; onChange: (s: number) => void }) {
  return (
    <div className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          onClick={() => onChange(n)}
          className={`w-6 h-6 rounded-full border text-xs transition-colors
            ${(score ?? 0) >= n
              ? "bg-accent border-accent text-white"
              : "border-border/60 text-muted hover:border-accent/50"}`}
        >{n}</button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------
export function EvalBenchView() {
  const bridge = desktop();
  const { selectedModel } = useStore(useShallow((s) => ({ selectedModel: s.selectedModel })));

  const [cases,       setCases]       = useState<EvalCase[]>([]);
  const [selectedId,  setSelectedId]  = useState<string | null>(null);
  const [editing,     setEditing]     = useState<Partial<EvalCase> | null>(null);
  const [results,     setResults]     = useState<EvalResult[]>([]);
  const [replaying,   setReplaying]   = useState(false);
  const [replayOut,   setReplayOut]   = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!bridge) return;
    const cs = await bridge.evals.getCases();
    setCases(cs);
  }, [bridge]);

  useEffect(() => { load(); }, [load]);

  const loadResults = useCallback(async (caseId: string) => {
    if (!bridge) return;
    const rs = await bridge.evals.getResults(caseId);
    setResults(rs.sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
  }, [bridge]);

  useEffect(() => {
    if (selectedId) loadResults(selectedId);
    else setResults([]);
  }, [selectedId, loadResults]);

  const selected = cases.find((c) => c.id === selectedId) ?? null;

  // ── Save ────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    if (!bridge || !editing) return;
    const saved = await bridge.evals.saveCase(editing);
    await load();
    setSelectedId(saved.id);
    setEditing(null);
  };

  const handleDelete = async (id: string) => {
    await bridge?.evals.deleteCase(id);
    if (selectedId === id) setSelectedId(null);
    await load();
  };

  // ── Replay ──────────────────────────────────────────────────────────────
  const handleReplay = useCallback(async () => {
    if (!selected || replaying || !bridge) return;
    setReplaying(true);
    setReplayOut({});

    // Deliberately sequential: an arena compares outputs without automatically
    // scheduling two large models onto the user's GPUs at the same time.
    const entrants = modelsForArena(selected);
    // Resolved once for the whole arena: the routing table is not expected to
    // change between entrants, and each entrant is the same run shape otherwise.
    const [roleModels, roleRoutes] = await Promise.all([runRoleModels(), runRoleRoutes()]);
    try {
      for (const model of entrants.length ? entrants : [selectedModel]) {
        let accumulated = "";
        const t0 = Date.now();
        const result = await bridge.evals.startResult(selected.id, undefined, model);
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => { if (!settled) { settled = true; resolve(); } };
          streamChat({
            messages: [{ role: "user", content: selected.input }],
            mode:    selected.mode,
            model,
            roleModels,
            roleRoutes,
            modeFlags: MODE_FLAGS[selected.mode] ?? {},
            onEvent: (ev) => {
              if (ev.type === "message" || ev.type === "response") {
                accumulated += ev.content;
                setReplayOut((current) => ({ ...current, [model]: accumulated }));
              }
            },
            onDone: async () => {
              await bridge.evals.updateResult(result.id, {
                endedAt: new Date().toISOString(), latencyMs: Date.now() - t0, output: accumulated,
              });
              finish();
            },
            onError: async (err) => {
              accumulated = `Error: ${err.message}`;
              setReplayOut((current) => ({ ...current, [model]: accumulated }));
              await bridge.evals.updateResult(result.id, {
                endedAt: new Date().toISOString(), latencyMs: Date.now() - t0, output: accumulated,
              });
              finish();
            },
          });
        });
      }
    } finally {
      setReplaying(false);
      await loadResults(selected.id);
    }
  }, [selected, replaying, bridge, selectedModel, loadResults]);

  const handleScore = async (resultId: string, score: number) => {
    if (!bridge || !selectedId) return;
    await bridge.evals.updateResult(resultId, { score });
    await loadResults(selectedId);
  };

  if (!bridge) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted text-sm">
        Model Arena is only available inside Memex Desktop.
      </div>
    );
  }

  return (
    <div className="flex flex-1 min-h-0">
      {/* ── Case list ── */}
      <aside className="w-56 flex-shrink-0 border-r border-border/60 flex flex-col">
        <div className="px-3 py-2.5 border-b border-border/40 flex items-center justify-between">
          <span className="text-xs font-semibold text-muted uppercase tracking-wide">Arena tasks</span>
          <button
            onClick={() => { setSelectedId(null); setEditing({ ...EMPTY }); }}
            className="text-accent text-xs hover:text-accent/80"
          >+ New task</button>
        </div>
        <div className="flex-1 overflow-y-auto py-1">
          {cases.length === 0 && (
            <p className="px-3 py-4 text-xs text-muted text-center">No arena tasks yet</p>
          )}
          {cases.map((c) => (
            <button
              key={c.id}
              onClick={() => { setSelectedId(c.id); setEditing(null); }}
              className={`w-full text-left px-3 py-2 transition-colors
                ${selectedId === c.id ? "bg-accent/10 text-text" : "text-muted hover:text-text hover:bg-surface2/40"}`}
            >
              <div className="text-xs font-medium truncate">{c.name || "Untitled"}</div>
              <div className="text-[10px] opacity-60 truncate">{modeLabel(c.mode)} · {c.model}</div>
            </button>
          ))}
        </div>
      </aside>

      {/* ── Main area ── */}
      <main className="flex flex-col flex-1 min-w-0 overflow-y-auto px-6 py-5 space-y-5">

        {/* Editor mode */}
        {editing && (
          <div className="space-y-4 max-w-2xl">
            <h2 className="text-sm font-semibold text-text">{editing.id ? "Edit arena task" : "New arena task"}</h2>
            <Field label="Name">
              <TextInput value={editing.name ?? ""} onChange={(v) => setEditing({ ...editing, name: v })} placeholder="My eval" />
            </Field>
            <Field label="Input prompt">
              <TextArea value={editing.input ?? ""} onChange={(v) => setEditing({ ...editing, input: v })}
                placeholder="Summarize the following article…" rows={4} />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Mode">
                <select
                  value={editing.mode ?? "chat"}
                  onChange={(e) => setEditing({ ...editing, mode: e.target.value as MemexMode })}
                  className="w-full px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm text-text focus:outline-none"
                >
                  {MODES.map((m) => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}
                </select>
              </Field>
              <Field label="Default model">
                <TextInput
                  value={editing.model ?? ""}
                  onChange={(model) => setEditing({ ...editing, model, models: [model, ...(editing.models ?? []).slice(1)] })}
                  placeholder="qwen3.8:27b"
                  mono
                />
              </Field>
            </div>
            <Field label="Arena models (one per line)">
              <TextArea
                value={modelsForArena({ model: editing.model ?? "", models: editing.models }).join("\n")}
                onChange={(value) => {
                  const models = value.split("\n").map((model) => model.trim()).filter(Boolean);
                  setEditing({ ...editing, models, model: models[0] ?? editing.model ?? "" });
                }}
                placeholder={"qwen3:14b\ngemma3:12b"}
                rows={3}
              />
              {/* D9(e): an empty entrant list is not "no model" — it silently means
                  "whatever the picker is showing when Run is pressed", and since the model
                  is now per-conversation, that value belongs to a thread rather than to
                  this case. Named so a comparison is never run against an unrecorded
                  entrant. */}
              <p className="text-[11px] text-muted">
                Entrants run one at a time to protect local GPU headroom.
                {modelsForArena({ model: editing.model ?? "", models: editing.models }).length === 0 && (
                  <> With no entrants listed, this case runs against the model selected in the
                    picker at the moment you press Run — currently{" "}
                    <span className="font-mono text-text/80">{selectedModel}</span>, which belongs to
                    the conversation in view, not to this case. List it above to pin it.</>
                )}
              </p>
            </Field>
            <Field label="Expected notes">
              <TextArea value={editing.expectedNotes ?? ""} onChange={(v) => setEditing({ ...editing, expectedNotes: v })}
                placeholder="Should mention X, avoid Y…" rows={2} />
            </Field>
            <Field label="Rubric">
              <TextArea value={editing.rubric ?? ""} onChange={(v) => setEditing({ ...editing, rubric: v })}
                placeholder="1=fails, 3=partial, 5=perfect…" rows={2} />
            </Field>
            <Field label="Workspace root (optional)">
              <TextInput value={editing.workspaceRoot ?? ""} onChange={(v) => setEditing({ ...editing, workspaceRoot: v })}
                placeholder="/path/to/workspace" mono />
            </Field>
            <div className="flex gap-2 pt-1">
              <button onClick={handleSave}
                className="px-4 py-1.5 rounded-lg bg-accent text-white text-sm hover:bg-accent/80">
                Save
              </button>
              <button onClick={() => setEditing(null)}
                className="px-4 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80">
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Selected case view */}
        {selected && !editing && (
          <div className="space-y-5 max-w-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-text">{selected.name || "Untitled"}</h2>
                <p className="text-xs text-muted mt-0.5">{modeLabel(selected.mode)} · {selected.model}</p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setEditing({ ...selected })}
                  className="text-xs px-3 py-1 rounded-lg border border-border/60 text-muted hover:text-text"
                >Edit</button>
                <button
                  onClick={() => handleDelete(selected.id)}
                  className="text-xs px-3 py-1 rounded-lg border border-red-500/30 text-red-400 hover:text-red-300"
                >Delete</button>
                <button
                  onClick={handleReplay}
                  disabled={replaying}
                  className="text-xs px-3 py-1.5 rounded-lg bg-accent text-white hover:bg-accent/80 disabled:opacity-50"
                >
                  {replaying ? "Running arena…" : `▶ Run ${modelsForArena(selected).length > 1 ? "arena" : "task"}`}
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <p className="text-[11px] text-muted uppercase tracking-wide">Input</p>
              <pre className="text-sm text-text/90 font-mono whitespace-pre-wrap bg-surface2/40 rounded-lg px-3 py-2 border border-border/40">
                {selected.input}
              </pre>
            </div>

            {selected.expectedNotes && (
              <div className="space-y-1">
                <p className="text-[11px] text-muted uppercase tracking-wide">Expected</p>
                <p className="text-sm text-text/80">{selected.expectedNotes}</p>
              </div>
            )}

            {selected.rubric && (
              <div className="space-y-1">
                <p className="text-[11px] text-muted uppercase tracking-wide">Rubric</p>
                <p className="text-sm text-text/80">{selected.rubric}</p>
              </div>
            )}

            {/* Live output during replay */}
            {Object.keys(replayOut).length > 0 && (
              <div className="space-y-1">
                <p className="text-[11px] text-muted uppercase tracking-wide">
                  {replaying ? "Arena output (streaming…)" : "Latest arena output"}
                </p>
                <div className="grid gap-2">
                  {Object.entries(replayOut).map(([model, output]) => (
                    <div key={model} className="border border-border/40 rounded-lg px-3 py-2">
                      <p className="mb-1 text-[11px] font-medium text-muted font-mono">{model}</p>
                      <pre className="text-sm text-text/90 whitespace-pre-wrap max-h-64 overflow-y-auto">{output}</pre>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Past results */}
            {results.length > 0 && (
              <div className="space-y-2">
                <p className="text-[11px] text-muted uppercase tracking-wide">Past results ({results.length})</p>
                {results.map((r) => (
                  <div key={r.id} className="border border-border/40 rounded-xl p-3 space-y-2">
                    <div className="flex items-center gap-3">
                      <span className="text-[10px] text-muted">{new Date(r.startedAt).toLocaleString()}</span>
                      {r.model && <span className="text-[10px] text-accent font-mono">{r.model}</span>}
                      {r.latencyMs && (
                        <span className="text-[10px] text-muted">{(r.latencyMs / 1000).toFixed(1)}s</span>
                      )}
                      <ScorePips score={r.score} onChange={(s) => handleScore(r.id, s)} />
                    </div>
                    <pre className="text-xs text-text/70 whitespace-pre-wrap max-h-32 overflow-y-auto">
                      {r.output.slice(0, 400)}{r.output.length > 400 ? "…" : ""}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Empty state */}
        {!selected && !editing && (
          <div className="flex-1 flex flex-col items-center justify-center text-center select-none">
            <div className="text-4xl mb-4 text-accent/40">◈</div>
            <p className="text-sm text-muted">Select an arena task or create a new one</p>
          </div>
        )}
      </main>
    </div>
  );
}
