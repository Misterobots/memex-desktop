/**
 * Agents — the deck (MEMEX_DECK_PLAN.md C1). A list of saved agent builds with
 * Create / Open / Duplicate / Delete; opening one enters the Loadout grid bound to
 * that build. Edits save as you make them — there is no save button to forget.
 *
 * Each build is also saved as a user AgentSpec overlay through the runtime (plan A4), which checks it
 * with the schema it loads with; refusals show on the agent's Guidance tab. Teams and Deploy live in
 * the Teams section (TeamBuilderView).
 */
import { useShallow } from "zustand/react/shallow";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadCatalog } from "../../lib/catalog";
import { createBuild, duplicateBuild, equippedIn, type AgentBuild } from "../../lib/deck";
import { listDeck, removeBuild, saveBuild } from "../../lib/deck-client";
import { itemById } from "../../lib/loadout";
import { withLocalModels } from "../../lib/local-models";
import { PioneerEmblem } from "../swarm/pioneerArt";
import { LoadoutView, RARITY_GLOW, seatOf } from "./LoadoutView";
import { EvalBenchView } from "./EvalBenchView";
import { AgentGuidancePanel } from "./AgentGuidancePanel";
import { TeamBuilderView } from "./TeamBuilderView";
import { LessonsView } from "./LessonsView";
import { consumeAgentsTarget, peekAgentsTarget } from "../../lib/agent-search";
import { deleteSpec, listSpecs, migrateBuilds, syncBuildSpec } from "../../lib/specs-api";
import { specIdFor } from "../../lib/deck-format";
import { tabAllowed, useStore } from "../../lib/store";

const HEX = "polygon(50% 0%, 93% 25%, 93% 75%, 50% 100%, 7% 75%, 7% 25%)";

const SAVE_DELAY_MS = 250;

function when(iso?: string): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function AgentBuilds() {
  const { catalog, error: catalogError } = useMemo(() => loadCatalog(), []);
  const [builds, setBuilds] = useState<AgentBuild[]>([]);
  const [skipped, setSkipped] = useState<Array<{ file: string; reason: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  /** Plan G4: the "New domain expert" template starts an expert with its charter and sources to fill in. */
  const [asExpert, setAsExpert] = useState(false);
  const [pane, setPane] = useState<"gear" | "guidance">("gear");
  /** Runtime issues with each build's AgentSpec, by build id (empty once accepted). */
  const [specIssues, setSpecIssues] = useState<Record<string, string[]>>({});

  const total = catalog ? catalog.slots.filter(s => s.id !== "belt").length + 3 : 14;

  const refresh = useCallback(async () => {
    try {
      const listing = await listDeck();
      setBuilds(listing.builds);
      // A global-search pick of an agent spec (plan D4) opens the build it was saved from.
      const target = consumeAgentsTarget("builds");
      const hit = target?.ref ? listing.builds.find(b => target.ref!.endsWith(`:${specIdFor(b.id)}`)) : undefined;
      if (hit) setOpenId(hit.id);
      setSkipped(listing.skipped);
      // One-time migration: builds saved before specs existed get their overlay now (idempotent).
      void listSpecs().then(async r => {
        if (!r.ok) return;
        const refused = await migrateBuilds(listing.builds, r.value);
        if (refused.length) setSpecIssues(m => ({ ...m, ...Object.fromEntries(refused.map(x => [x.build.id, x.issues])) }));
      });
    } catch (e) {
      setNotice(`Could not read the deck: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  // Edits from the editor are applied to the list immediately and written after a
  // short pause; the last write is flushed if the editor closes first.
  const pending = useRef<{ build: AgentBuild; timer: ReturnType<typeof setTimeout> } | null>(null);
  const writePending = useCallback(async () => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    try {
      await saveBuild(p.build);
    } catch (e) { setNotice(`Not saved: ${e instanceof Error ? e.message : String(e)}`); return; }
    const spec = await syncBuildSpec(p.build);
    setSpecIssues(m => ({ ...m, [p.build.id]: spec.ok ? [] : spec.issues }));
  }, []);
  useEffect(() => () => { void writePending(); }, [writePending]);

  const onBuildChange = useCallback((build: AgentBuild) => {
    setBuilds(list => list.some(b => b.id === build.id) ? list.map(b => b.id === build.id ? build : b) : [build, ...list]);
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { build, timer: setTimeout(() => { void writePending(); }, SAVE_DELAY_MS) };
  }, [writePending]);

  const create = async () => {
    if (!catalog) return;
    const base = createBuild(catalog, newName);
    const build = asExpert
      ? { ...base, spec: { expert: { domain: "", charter: "", knowledge_sources: [] } } }
      : base;
    try {
      await saveBuild(build);
      void syncBuildSpec(build);
      setBuilds(list => [build, ...list]);
      setCreating(false);
      setNewName("");
      setPane(asExpert ? "guidance" : "gear");
      setAsExpert(false);
      setOpenId(build.id);
    } catch (e) { setNotice(`Not created: ${e instanceof Error ? e.message : String(e)}`); }
  };

  const duplicate = async (build: AgentBuild) => {
    const copy = duplicateBuild(build);
    try {
      await saveBuild(copy);
      void syncBuildSpec(copy);
      setBuilds(list => [copy, ...list]);
      setNotice(`Duplicated as “${copy.name}”.`);
    } catch (e) { setNotice(`Not duplicated: ${e instanceof Error ? e.message : String(e)}`); }
  };

  const remove = async (build: AgentBuild) => {
    if (!window.confirm(`Delete “${build.name}”? This removes its build file and cannot be undone.`)) return;
    try {
      await removeBuild(build.id);
      void deleteSpec("agents", specIdFor(build.id)); // its spec goes with it; a team still naming it shows a problem
      setBuilds(list => list.filter(b => b.id !== build.id));
      setNotice(`Deleted “${build.name}”.`);
    } catch (e) { setNotice(`Not deleted: ${e instanceof Error ? e.message : String(e)}`); }
  };

  const open = builds.find(b => b.id === openId);
  if (open) {
    const back = () => { void writePending().then(() => { setOpenId(null); setPane("gear"); void refresh(); }); };
    const issues = specIssues[open.id] ?? [];
    const paneTab = (id: "gear" | "guidance", label: string) => (
      <button key={id} role="tab" aria-selected={pane === id} onClick={() => setPane(id)}
        className={`rounded-md px-2.5 py-1 text-xs ${pane === id ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"}`}>
        {label}{id === "guidance" && issues.length > 0 ? " ⚠" : ""}
      </button>
    );
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div role="tablist" aria-label={`${open.name} sections`} className="flex h-9 flex-shrink-0 items-center gap-1 border-b border-border/60 px-4">
          {paneTab("gear", "Gear")}
          {paneTab("guidance", "Guidance")}
          {pane === "guidance" && <button onClick={back} className="ml-auto text-xs text-muted hover:text-text">Back to agents</button>}
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 [&>*]:min-h-0 [&>*]:min-w-0 [&>*]:flex-1">
          {pane === "guidance"
            ? <AgentGuidancePanel build={open} onChange={onBuildChange} issues={issues} />
            : <LoadoutView build={open} onBuildChange={onBuildChange} onBack={back} />}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 lg:p-6">
      <div className="mx-auto w-full max-w-4xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="mb-3 h-1 w-10 rounded-full bg-accent/70" aria-hidden="true" />
            <h1 className="text-xl font-semibold text-text">Agents</h1>
            <p className="mt-1 max-w-xl text-sm text-muted">Build named agents from models, skills and tools. Each one speaks for a Pioneer and is saved as its own file.</p>
          </div>
          {!creating && (
            <div className="flex shrink-0 gap-2">
              <button
                onClick={() => { setAsExpert(true); setCreating(true); }}
                disabled={!catalog}
                className="rounded-lg border border-accent/40 px-3 py-2 text-sm text-accent hover:bg-accent/10 disabled:opacity-50"
              >
                New domain expert
              </button>
              <button
                onClick={() => { setAsExpert(false); setCreating(true); }}
                disabled={!catalog}
                className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-canvas hover:bg-accentdim disabled:opacity-50"
              >
                Create agent
              </button>
            </div>
          )}
        </div>

        {catalogError && <div className="mt-3 text-xs text-yellow">Catalog unavailable: {catalogError}</div>}

        {creating && (
          <form
            className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-surface2/30 p-3"
            onSubmit={(e) => { e.preventDefault(); void create(); }}
          >
            <label className="sr-only" htmlFor="new-agent-name">Agent name</label>
            <input
              id="new-agent-name"
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={asExpert ? "Name your expert, e.g. Tax adviser" : "Name your agent"}
              className="min-w-0 flex-1 rounded-lg border border-border/60 bg-surface2 px-3 py-2 text-sm text-text focus:outline-none focus:ring-1 focus:ring-accent/60"
            />
            <button type="submit" className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-canvas hover:bg-accentdim">Create</button>
            <button type="button" onClick={() => { setCreating(false); setNewName(""); }} className="rounded-lg border border-border/60 px-3 py-2 text-sm text-muted hover:text-text">Cancel</button>
          </form>
        )}

        {notice && <div role="status" className="mt-3 text-xs text-muted">{notice}</div>}

        {skipped.length > 0 && (
          <div role="alert" className="mt-3 rounded-lg border border-yellow/40 bg-yellow/5 p-3 text-xs text-yellow">
            {skipped.length} build file{skipped.length === 1 ? "" : "s"} could not be read and {skipped.length === 1 ? "was" : "were"} left untouched:
            <ul className="mt-1 list-disc pl-5 text-muted">
              {skipped.map(s => <li key={s.file}><span className="font-mono">{s.file}</span> — {s.reason}</li>)}
            </ul>
          </div>
        )}

        {loading ? (
          <div className="mt-8 text-sm text-muted">Loading agents…</div>
        ) : builds.length === 0 ? (
          <div className="mt-10 rounded-xl border border-dashed border-border/60 p-8 text-center">
            <div className="text-base text-text">No agents yet</div>
            <p className="mx-auto mt-1 max-w-sm text-sm text-muted">Create one to pick its model, skills and tools on the loadout grid.</p>
          </div>
        ) : (
          <ul className="mt-5 grid gap-3 sm:grid-cols-2">
            {builds.map(build => {
              const seat = seatOf(build.seat);
              const weaponId = typeof build.gear.weapon === "string" ? build.gear.weapon : null;
              const core = catalog ? itemById(withLocalModels(catalog, null, [weaponId]), "weapon", weaponId) : null;
              // The medallion is the agent's identity, so it stays Memex teal; rarity colours
              // (mythic is red, which reads as an error) appear only on the core-model chip.
              const hue = "#00cca8";
              const coreHue = core ? (RARITY_GLOW[core.rarity] ?? RARITY_GLOW.common!) : undefined;
              const count = equippedIn(build);
              return (
                <li
                  key={build.id}
                  data-testid={`agent-${build.id}`}
                  className="group flex flex-col rounded-xl border border-border/60 bg-gradient-to-br from-surface2/50 to-surface p-4 transition-colors hover:border-accent/40"
                >
                  <div className="flex items-start gap-3">
                    <div className="relative h-12 w-12 shrink-0" style={{ filter: `drop-shadow(0 0 6px ${hue}40)` }} aria-hidden="true">
                      <div className="absolute inset-0" style={{ clipPath: HEX, background: hue }} />
                      <div className="absolute inset-[2px] flex items-center justify-center bg-canvas" style={{ clipPath: HEX, color: hue }}>
                        <PioneerEmblem seat={seat.key} size={22} />
                      </div>
                    </div>
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-sm font-semibold text-text" title={build.name}>{build.name}</h2>
                      <div className="mt-0.5 text-[10px] uppercase tracking-widest text-muted">
                        {build.seat ? `${seat.label}${seat.persona ? ` · ${seat.persona}` : ""}` : "Draft · no seat yet"}
                      </div>
                    </div>
                  </div>
                  <p className="mt-3 line-clamp-2 min-h-[2.25rem] text-xs text-muted">{build.intent || "No intent written yet."}</p>
                  <div className="mt-3 flex items-center gap-2 text-[10px]">
                    <span className="min-w-0 truncate rounded border border-border/60 bg-canvas/60 px-1.5 py-0.5 text-muted" style={coreHue ? { borderLeft: `2px solid ${coreHue}` } : undefined} title={core ? `Core model: ${core.name}` : "No core model equipped"}>
                      {core ? core.name : "no core model"}
                    </span>
                    <span className="ml-auto shrink-0 font-mono text-faint">edited {when(build.updatedAt)}</span>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <div className="h-1 flex-1 overflow-hidden rounded bg-surface" role="progressbar" aria-label="Equipped" aria-valuemin={0} aria-valuemax={total} aria-valuenow={count}>
                      <div className="h-1 rounded bg-accent transition-all" style={{ width: `${Math.round((count / total) * 100)}%` }} />
                    </div>
                    <span className="font-mono text-[10px] text-faint">equipped {count}/{total}</span>
                  </div>
                  <div className="mt-4 flex gap-2">
                    <button onClick={() => setOpenId(build.id)} aria-label={`Open ${build.name}`} className="flex-1 rounded-lg border border-accent/30 bg-accent/10 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/20">Open</button>
                    <button onClick={() => void duplicate(build)} aria-label={`Duplicate ${build.name}`} className="rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted hover:text-text">Duplicate</button>
                    <button onClick={() => void remove(build)} aria-label={`Delete ${build.name}`} className="rounded-lg border border-border/60 px-3 py-1.5 text-xs text-red hover:bg-red/10">Delete</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * Agents hub: the saved builds, and the Model Arena where models are compared
 * head to head (the old Eval Bench). The arena is its own feature, so it follows
 * the backend's `eval` flag and is simply absent when that is revoked.
 */
export function AgentsView({ initial = "builds" }: { initial?: "builds" | "teams" | "lessons" | "arena" }) {
  const { codeEnabled, featureFlags } = useStore(useShallow((s) => ({ codeEnabled: s.codeEnabled, featureFlags: s.featureFlags })));
  const arenaAllowed = tabAllowed({ codeEnabled, featureFlags }, "eval");
  const [section, setSection] = useState<"builds" | "teams" | "lessons" | "arena">(() => peekAgentsTarget()?.section ?? initial);
  const shown = section === "arena" && !arenaAllowed ? "builds" : section;
  const tab = (id: "builds" | "teams" | "lessons" | "arena", label: string) => (
    <button
      key={id}
      role="tab"
      aria-selected={shown === id}
      onClick={() => setSection(id)}
      className={`rounded-md px-2.5 py-1 text-xs transition-colors ${shown === id ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"}`}
    >{label}</button>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div role="tablist" aria-label="Agents" className="flex h-10 flex-shrink-0 items-center gap-1 border-b border-border/60 bg-surface px-4">
        {tab("builds", "Builds")}
        {tab("teams", "Teams")}
        {tab("lessons", "Lessons")}
        {arenaAllowed && tab("arena", "Model Arena")}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 [&>*]:min-h-0 [&>*]:min-w-0 [&>*]:flex-1">
        {shown === "arena" ? <EvalBenchView /> : shown === "teams" ? <TeamBuilderView /> : shown === "lessons" ? <LessonsView /> : <AgentBuilds />}
      </div>
    </div>
  );
}
