/**
 * MemoryView — search, inspect, delete, and pin memories in MemPalace.
 * Works in both Electron and the web app: getMempalace() resolves to the active
 * profile's MemPalace URL on desktop and the same-origin "/mp" proxy on the web,
 * so no Electron bridge is required.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { getMempalace } from "../../lib/runtime-urls";
import { apiFetch } from "../../lib/api-fetch";
import { consumePendingMemoryQuery } from "../../lib/memory-search";

// ---------------------------------------------------------------------------
// Types (matches MemPalace API)
// ---------------------------------------------------------------------------
interface MemRecord {
  id:           string;
  content:      string;
  score?:       number;
  memory_type?: string;
  domain?:      string;
  metadata?:    Record<string, string | number | boolean>;
  created_at?:  string;
  pinned?:      boolean;
}

interface MemStats {
  total:     number;
  breakdown: Array<{ type: string; domain: string; count: number }>;
}

/** Present only when the in-process Memex Memory service is the active endpoint. */
interface MemoryHealth {
  status?: string;
  service?: string;
  embedder?: {
    model?: string;
    revision?: string;
    dim?: number;
    prefix_scheme?: string;
  };
}

function NativeEmbedderCard({ health }: { health: MemoryHealth | null }) {
  const embedder = health?.embedder;
  // Older/external MemPalace endpoints deliberately do not have to imitate the
  // native service's identity shape. Only claim the bundled model when the
  // running endpoint positively identifies it.
  if (!embedder?.model || !/embeddinggemma/i.test(embedder.model)) return null;

  const revision = embedder.revision ? embedder.revision.slice(0, 8) : null;
  return (
    <section
      className="border-b border-border/40 bg-accent/5 px-3 py-2.5"
      data-testid="native-embedder-status"
      aria-label="Memex Memory native embedder"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-accent">Memex Memory</span>
        <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[9px] font-medium text-accent">Active</span>
      </div>
      <div className="mt-1 text-xs font-medium text-text/90">EmbeddingGemma 2 text</div>
      <div className="mt-0.5 text-[10px] text-muted">
        Bundled native embedder{embedder.dim ? ` · ${embedder.dim} dimensions` : ""}
        {revision ? ` · revision ${revision}` : ""}
      </div>
      <p className="mt-1 text-[10px] leading-relaxed text-muted">
        Used for memory search and storage. It is not pulled through Ollama and is not assignable to Pioneer roles.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// MemPalace fetch helper — same-origin "/mp" proxy on web, profile URL on desktop
// ---------------------------------------------------------------------------
async function mpFetch(path: string, init?: RequestInit) {
  const base = getMempalace();
  // An unset address would otherwise become a request to this app's own origin.
  if (!base) throw new Error("No memory service is configured. Run guided setup or add its address in Settings.");
  return apiFetch(`${base}${path}`, { headers: { "Content-Type": "application/json" }, ...init });
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export function MemoryView() {
  const [query,    setQuery]    = useState("");
  const [results,  setResults]  = useState<MemRecord[]>([]);
  const [selected, setSelected] = useState<MemRecord | null>(null);
  const [status,   setStatus]   = useState<"idle" | "loading" | "error">("idle");
  const [msg,      setMsg]      = useState<string | null>(null);
  const [stats,    setStats]    = useState<MemStats | null>(null);
  const [health,   setHealth]   = useState<MemoryHealth | null>(null);
  const [searched, setSearched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const closeDetailRef = useRef<HTMLButtonElement>(null);
  const resultTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < 768);

  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const closeDetail = (focusSearch = false) => {
    setSelected(null);
    const restoreFocus = () => {
      if (focusSearch || !resultTriggerRef.current?.isConnected) inputRef.current?.focus();
      else resultTriggerRef.current.focus();
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(restoreFocus);
    else window.setTimeout(restoreFocus, 0);
  };

  useEffect(() => {
    if (!selected || !narrow) return;
    closeDetailRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDetail();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = detailRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selected?.id, narrow]);

  const search = useCallback(async (q: string) => {
    setStatus("loading");
    setMsg(null);
    setSearched(true);
    try {
      const res = await mpFetch("/v1/memories/search", {
        method: "POST",
        body: JSON.stringify({ query: q || "*", limit: 30 }),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const arr: MemRecord[] = Array.isArray(data) ? data : (data.results ?? []);
      // MemPalace stores the "pinned" flag inside metadata.
      setResults(arr.map((m) => ({ ...m, pinned: !!(m.metadata && (m.metadata as Record<string, unknown>).pinned) })));
      setStatus("idle");
    } catch (e: any) {
      setStatus("error");
      setMsg(e?.name === "TimeoutError" || e?.name === "AbortError"
        ? "Search timed out — MemPalace's embedding backend may be down."
        : `Search failed: ${e.message}`);
    }
  }, []);

  // Load the (fast, GET) stats overview on mount. Search is explicit so a slow
  // embedding backend doesn't stall every open.
  const loadStats = useCallback(async () => {
    try {
      const res = await mpFetch("/v1/memories/stats", { signal: AbortSignal.timeout(6000) });
      if (res.ok) setStats(await res.json());
    } catch { /* stats are best-effort */ }
  }, []);

  // The native service adds embedder identity to its normal health response.
  // This stays a best-effort read so an older/external MemPalace remains fully
  // usable and does not turn opening Memory into a blocking health check.
  const loadHealth = useCallback(async () => {
    try {
      const res = await mpFetch("/health", { signal: AbortSignal.timeout(6000) });
      if (res.ok) setHealth(await res.json());
    } catch { /* Native identity is optional presentation, not a requirement. */ }
  }, []);

  useEffect(() => { void loadStats(); void loadHealth(); }, [loadHealth, loadStats]);

  // A memory picked in the command palette opens here already searched.
  useEffect(() => {
    const pending = consumePendingMemoryQuery();
    if (pending) { setQuery(pending); void search(pending); }
  }, [search]);

  const deleteMemory = async (id: string) => {
    try {
      const res = await mpFetch(`/v1/memories/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setResults((r) => r.filter((m) => m.id !== id));
      if (selected?.id === id) closeDetail(true);
      setMsg("Memory deleted");
    } catch (e: any) { setMsg(`Delete failed: ${e.message}`); }
  };

  const pinMemory = async (rec: MemRecord) => {
    try {
      const pinned = !rec.pinned;
      const res = await mpFetch(`/v1/memories/${rec.id}`, {
        method: "PATCH",
        body: JSON.stringify({ metadata: { ...rec.metadata, pinned } }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setResults((r) => r.map((m) => m.id === rec.id ? { ...m, pinned } : m));
      if (selected?.id === rec.id) setSelected((s) => s ? { ...s, pinned } : s);
      setMsg(pinned ? "Memory pinned" : "Memory unpinned");
    } catch (e: any) { setMsg(`Pin failed: ${e.message}`); }
  };

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left: search + list — full width on mobile, fixed rail on desktop */}
      <div className="w-full md:w-80 flex flex-col border-r border-border/40 flex-shrink-0">
        <div className="p-3 border-b border-border/40">
          <div className="flex gap-2">
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && search(query)}
              placeholder="Search memories…"
              className="flex-1 px-3 py-1.5 text-sm bg-surface2 rounded-xl border border-border/60 text-text
                focus:outline-none focus:ring-1 focus:ring-accent/60 placeholder-muted"
            />
            <button
              onClick={() => search(query)}
              disabled={status === "loading"}
              className="px-3 py-1.5 text-xs rounded-xl bg-accent text-white hover:bg-accent/80 disabled:opacity-50"
            >Search</button>
          </div>
        </div>

        <NativeEmbedderCard health={health} />

        {stats && (
          <div className="px-3 py-2 border-b border-border/40 text-[10px] text-muted">
            <span className="text-text/70 font-medium">{stats.total.toLocaleString()}</span> memories
            {stats.breakdown?.length > 0 && (
              <> · {[...stats.breakdown].sort((a, b) => b.count - a.count).slice(0, 3)
                .map((b) => `${b.domain} (${b.count})`).join(" · ")}</>
            )}
          </div>
        )}

        {msg && status !== "error" && (
          <div className="px-3 py-1.5 text-xs text-muted border-b border-border/40 bg-surface2/40 flex justify-between">
            <span>{msg}</span>
            <button onClick={() => setMsg(null)} aria-label="Dismiss message" className="text-muted hover:text-text">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M2 2l8 8M10 2L2 10" /></svg>
            </button>
          </div>
        )}

        {status === "error" && (
          <div role="alert" className="px-3 py-2 text-xs text-red-400 border-b border-border/40">{msg ?? "Search failed"}</div>
        )}

        <div className="flex-1 overflow-y-auto">
          {status === "loading" && (
            <div className="flex justify-center py-8 text-muted text-sm">Searching…</div>
          )}
          {results.map((m) => (
            <button
              key={m.id}
              onClick={(event) => { resultTriggerRef.current = event.currentTarget; setSelected(m); }}
              className={`w-full text-left px-3 py-2.5 border-b border-border/20 transition-colors
                ${selected?.id === m.id ? "bg-accent/10 border-l-2 border-l-accent" : "hover:bg-surface2/40"}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-text/80 line-clamp-2">{m.content}</div>
                  <div className="text-[10px] text-muted mt-0.5 flex gap-2">
                    {m.score !== undefined && <span>score: {m.score.toFixed(3)}</span>}
                    {m.pinned && <span className="text-accent">Pinned</span>}
                    {m.created_at && <span>{new Date(m.created_at).toLocaleDateString()}</span>}
                  </div>
                </div>
              </div>
            </button>
          ))}
          {results.length === 0 && status === "idle" && (
            <p className="px-3 py-6 text-center text-xs text-muted">
              {searched ? "No memories found" : "Search to explore stored memories"}
            </p>
          )}
        </div>

        <div className="px-3 py-2 border-t border-border/40 text-[10px] text-muted">
          {results.length} result{results.length !== 1 ? "s" : ""} from MemPalace
        </div>
      </div>

      {/* Right: detail pane — full-screen overlay on mobile, side pane on desktop */}
      {selected ? (
        <div
          ref={detailRef}
          role={narrow ? "dialog" : "region"}
          aria-modal={narrow ? true : undefined}
          aria-labelledby="memory-detail-title"
          tabIndex={narrow ? -1 : undefined}
          className="fixed inset-0 z-40 bg-canvas flex flex-col overflow-hidden md:static md:z-auto md:flex-1"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-border/40 flex-shrink-0">
            <h2 id="memory-detail-title" className="text-xs font-semibold text-muted uppercase tracking-wide">Memory detail</h2>
            <div className="flex items-center gap-2">
              <button
                onClick={() => pinMemory(selected)}
                aria-label={selected.pinned ? "Unpin memory" : "Pin memory"}
                title={selected.pinned ? "Unpin" : "Pin"}
                className="p-1 rounded hover:bg-surface2/60 text-sm"
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M5 2.5h6M6 2.5v3l-2 2v1h8v-1l-2-2v-3M8 8.5v5" />
                </svg>
              </button>
              <button
                onClick={() => {
                  if (window.confirm("Delete this saved memory? This cannot be undone.")) void deleteMemory(selected.id);
                }}
                title="Delete memory"
                className="p-1 rounded hover:bg-red/10 text-red-400 text-xs"
              >Delete</button>
              <button ref={closeDetailRef} type="button" aria-label="Close memory detail" onClick={() => closeDetail()} className="text-muted hover:text-text p-0.5">
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M2 2l8 8M10 2L2 10" />
                </svg>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div>
              <div className="text-[10px] text-muted uppercase tracking-wide mb-1">Content</div>
              <p className="text-sm text-text/90 leading-relaxed whitespace-pre-wrap">{selected.content}</p>
            </div>

            {selected.metadata && Object.keys(selected.metadata).length > 0 && (
              <div>
                <div className="text-[10px] text-muted uppercase tracking-wide mb-1">Metadata</div>
                <div className="space-y-1">
                  {Object.entries(selected.metadata).map(([k, v]) => (
                    <div key={k} className="flex gap-2 text-xs">
                      <span className="text-muted min-w-[100px] font-mono">{k}</span>
                      <span className="text-text/80">{String(v)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="text-[10px] text-muted uppercase tracking-wide mb-1">ID</div>
              <code className="text-[10px] font-mono text-text/50 break-all">{selected.id}</code>
            </div>
          </div>
        </div>
      ) : (
        <div className="hidden md:flex flex-1 items-center justify-center text-muted text-sm">
          Select a memory to inspect
        </div>
      )}
    </div>
  );
}
