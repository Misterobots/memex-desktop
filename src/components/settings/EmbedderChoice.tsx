import { useEffect, useMemo, useState } from "react";
import { desktop } from "../../lib/desktop";

type Setting = { provider: "gemma" | "ollama"; model?: string };

const BUNDLED = "gemma";
const OTHER = "__other__";
// Names that look like embedding models, to keep chat models out of the list. "Other" covers anything else.
const LOOKS_LIKE_EMBEDDER = /embed|bge|minilm|e5-|gte|arctic|nomic|mxbai|snowflake/i;

const valueOf = (setting: Setting) => (setting.provider === "ollama" && setting.model ? `ollama:${setting.model}` : BUNDLED);

/**
 * Settings → Embeddings: which embedder the runtime routes with. Memory is shown beside it but is not a choice:
 * its stored memories are tied to the model that made them.
 */
export function EmbedderChoice() {
  const bridge = desktop();
  const [saved, setSaved] = useState<Setting>({ provider: "gemma" });
  const [choice, setChoice] = useState(BUNDLED);
  const [custom, setCustom] = useState("");
  const [installed, setInstalled] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!bridge?.harness?.getEmbedder) return;
    let alive = true;
    bridge.harness.getEmbedder().then((setting) => {
      if (!alive) return;
      setSaved(setting);
      setChoice(valueOf(setting));
    }).catch(() => {});
    (async () => {
      try {
        const lanes = (await bridge.engines.list()).filter((lane) => lane.kind === "ollama");
        const rows = (await Promise.all(lanes.map((lane) => bridge.engines.models(lane.id).catch(() => [])))).flat();
        if (alive) setInstalled([...new Set(rows.map((row) => row.model))].filter((name) => LOOKS_LIKE_EMBEDDER.test(name)).sort());
      } catch { /* the list is a convenience; "Other" still works */ }
    })();
    return () => { alive = false; };
  }, [bridge]);

  const options = useMemo(() => {
    const names = new Set(installed);
    if (saved.provider === "ollama" && saved.model) names.add(saved.model);
    return [...names].sort();
  }, [installed, saved]);

  if (!bridge?.harness?.setEmbedder) return <p className="text-xs text-muted">Available in the desktop app.</p>;

  const wanted: Setting = choice === BUNDLED ? { provider: "gemma" }
    : choice === OTHER ? { provider: "ollama", model: custom.trim() }
    : { provider: "ollama", model: choice.replace(/^ollama:/, "") };
  const unchanged = valueOf(wanted) === valueOf(saved);
  const unusable = choice === OTHER && !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/.test(custom.trim());

  const apply = async () => {
    setBusy(true); setNotice(""); setError("");
    try {
      const result = await bridge.harness.setEmbedder(wanted);
      setSaved(result.embedder);
      setChoice(valueOf(result.embedder));
      if (valueOf(result.embedder) !== valueOf(wanted)) setError("That embedder was not accepted, so the bundled one is in use.");
      else setNotice(result.status.state === "disabled"
        ? "Saved. It applies the next time the built-in runtime starts."
        : "Saved. The built-in runtime restarted to use it.");
    } catch { setError("Could not save the embedder."); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label htmlFor="routing-embedder" className="text-sm text-text/90">Routing</label>
        <p className="text-xs text-muted">Compares what you ask against examples to pick the right kind of help without a model call. Memex picks EmbeddingGemma 2 unless you choose otherwise.</p>
        <div className="flex flex-wrap items-center gap-2">
          <select
            id="routing-embedder"
            value={choice}
            onChange={(e) => { setChoice(e.target.value); setNotice(""); setError(""); }}
            className="min-w-[16rem] rounded-lg border border-border/60 bg-surface2 px-3 py-1.5 text-sm text-text"
          >
            <option value={BUNDLED}>EmbeddingGemma 2 (bundled, default)</option>
            {options.map((name) => <option key={name} value={`ollama:${name}`}>Ollama · {name}</option>)}
            <option value={OTHER}>Another Ollama model…</option>
          </select>
          {choice === OTHER && (
            <input
              aria-label="Ollama embedding model"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="model name, e.g. bge-m3"
              className="w-56 rounded-lg border border-border/60 bg-surface2 px-3 py-1.5 font-mono text-xs text-text"
            />
          )}
          <button
            onClick={() => void apply()}
            disabled={busy || unchanged || unusable}
            className="rounded-lg border border-border/60 bg-surface2 px-3 py-1.5 text-sm hover:bg-surface2/80 disabled:opacity-40"
          >{busy ? "Applying…" : "Apply"}</button>
        </div>
        {choice !== BUNDLED && (
          <p className="text-xs text-muted">The model must already be installed on your Ollama host; Memex does not download it. The similarity threshold was tuned for EmbeddingGemma 2, so another model starts stricter and may answer less often.</p>
        )}
        {notice && <p role="status" className="text-xs text-accent">{notice}</p>}
        {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      </div>

      <div className="space-y-0.5">
        <div className="text-sm text-text/90">Memory</div>
        <p className="text-xs text-muted">EmbeddingGemma 2, bundled. Memory keeps the model its stored memories were made with, because vectors from different models cannot be compared. Changing it would need a re-embedding step that does not exist yet.</p>
      </div>
    </div>
  );
}
