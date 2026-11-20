/**
 * Team editor (plan A4): a team's members, edges, loop and culture, with a preview of the resolved team
 * graph, and Deploy (plan C2): put one of your agents into a member's slot.
 *
 * Module teams are read-only; every edit is saved by the runtime as a user overlay that edits the team
 * in place (docs/specs/AGENT_TEAM_SPEC.md section 2). When an overlay exists, it is what you edit.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  deleteSpec, deploySpec, getTeam, listSpecs, saveSpec,
  type SpecListing, type SpecSummary, type TeamView,
} from "../../lib/specs-api";
import { BundleImport, downloadBundle } from "./BundleImport";
import { consumeAgentsTarget } from "../../lib/agent-search";
import { harnessStatus, HARNESS_LABEL, type HarnessRuntime, type HarnessStatus } from "../../lib/harness-api";
import { HarnessConsentDialog } from "../settings/HarnessSettings";

const EDGE_KINDS = ["delegates_to", "reviewed_by", "consults", "observes", "escalates_to"] as const;
const field = "rounded-md border border-border/60 bg-surface2 px-2 py-1 text-xs text-text focus:outline-none focus:ring-1 focus:ring-accent/60";
const btn = "rounded-md border border-border/60 px-2.5 py-1 text-xs text-muted hover:text-text disabled:opacity-50";

type RawMember = { id: string; agent_ref: string; count?: number | "auto"; overrides?: Record<string, unknown>;
  runtime?: "memex" | HarnessRuntime };
type Edge = { from: string; to: string; kind: string };

/** The ref to edit for a team: the user overlay that edits it in place, when there is one. */
export function editableRef(listing: SpecListing, ref: string): string {
  const bare = ref.split(":")[1];
  const shadow = listing.teams.find(t => t.namespace === "user" && t.id === bare && t.extends === ref);
  return shadow ? shadow.ref : ref;
}

/** The overlay to save for a team after edits. Bare member refs are qualified to their own module. */
export function teamOverlay(ref: string, raw: Record<string, unknown>, editable: boolean, view: TeamView,
                            edits: { members: RawMember[]; edges: Edge[]; culture: string; max_parallel: number; judge: string }) {
  const ns = ref.split(":")[0];
  const qualify = (r: string) => (r.includes(":") ? r : `${ns}:${r}`);
  return {
    spec: "team/1",
    id: String(raw.id),
    version: String(raw.version ?? "1.0.0"),
    name: view.name,
    ...(editable
      ? { extends: raw.extends ?? null, base_version: raw.base_version ?? null }
      : { extends: ref, base_version: String(raw.version ?? "1.0.0") }),
    members: edits.members.map(m => ({ ...m, agent_ref: qualify(m.agent_ref) })),
    edges: edits.edges,
    culture: edits.culture,
    max_parallel: edits.max_parallel,
    judge: edits.judge,
  };
}

/** Members on a circle, edges as labelled arrows. A preview, not an editor. */
export function TeamGraph({ team }: { team: TeamView }) {
  const size = 280, r = 100, c = size / 2;
  const pos = new Map(team.members.map((m, i) => {
    const a = (2 * Math.PI * i) / Math.max(team.members.length, 1) - Math.PI / 2;
    return [m.id, { x: c + r * Math.cos(a), y: c + r * Math.sin(a) }] as const;
  }));
  return (
    <svg role="img" aria-label={`${team.name} team graph`} viewBox={`0 0 ${size} ${size}`} className="h-64 w-full max-w-xs">
      <defs>
        <marker id="tg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="currentColor" className="text-muted" />
        </marker>
      </defs>
      {team.edges.map((e, i) => {
        const a = pos.get(e.from), b = pos.get(e.to);
        if (!a || !b) return null;
        const t = 0.82;
        return (
          <g key={`${e.from}-${e.to}-${i}`} className="text-muted">
            <line x1={a.x} y1={a.y} x2={a.x + (b.x - a.x) * t} y2={a.y + (b.y - a.y) * t} stroke="currentColor" strokeWidth="1" markerEnd="url(#tg-arrow)" />
            <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 3} fontSize="7" textAnchor="middle" fill="currentColor">{e.kind.replace("_", " ")}</text>
          </g>
        );
      })}
      {team.members.map(m => {
        const p = pos.get(m.id)!;
        const own = !m.agent_ref.startsWith("core:") && m.agent_ref.split(":")[0] === "user";
        return (
          <g key={m.id}>
            <circle cx={p.x} cy={p.y} r="18" className={own ? "fill-accent/20 stroke-accent" : "fill-surface2 stroke-border"} strokeWidth="1.5" />
            <text x={p.x} y={p.y + 3} fontSize="8" textAnchor="middle" className="fill-text">{m.role.slice(0, 10)}</text>
            <text x={p.x} y={p.y + 30} fontSize="7" textAnchor="middle" className="fill-muted">{m.name.slice(0, 18)}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function TeamBuilderView() {
  const [listing, setListing] = useState<SpecListing | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ ref: string; raw: Record<string, unknown>; editable: boolean; team: TeamView | null; issues: string[] } | null>(null);
  const [members, setMembers] = useState<RawMember[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [culture, setCulture] = useState("");
  const [maxParallel, setMaxParallel] = useState(3);
  const [judge, setJudge] = useState("user");
  const [issues, setIssues] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [deploy, setDeploy] = useState<{ member: string; agent: string }>({ member: "", agent: "" });
  const [newEdge, setNewEdge] = useState<Edge>({ from: "", to: "", kind: "delegates_to" });
  const [harness, setHarness] = useState<HarnessStatus | null>(null);
  const [asking, setAsking] = useState<{ index: number; runtime: HarnessRuntime } | null>(null);
  useEffect(() => { void harnessStatus().then((r) => { if (r.ok) setHarness(r.value); }); }, []);
  /** Plan H1 (C14): an external runtime needs the provider's consent first. */
  const pickRuntime = (index: number, runtime: "memex" | HarnessRuntime) => {
    if (runtime !== "memex" && !harness?.harnesses[runtime]?.consent) { setAsking({ index, runtime }); return; }
    setMembers((ms) => ms.map((x, j) => j === index ? { ...x, runtime } : x));
  };

  const refresh = useCallback(async () => {
    const r = await listSpecs();
    if (r.ok) setListing(r.value);
    else setIssues(r.issues);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const open = useCallback(async (ref: string, keepNotice = false) => {
    setIssues([]);
    if (!keepNotice) setNotice("");
    const target = listing ? editableRef(listing, ref) : ref;
    const r = await getTeam(target);
    if (!r.ok) { setIssues(r.issues); return; }
    setSelected(target);
    setDetail(r.value);
    const ns = target.split(":")[0];
    const raw = (r.value.raw.members as RawMember[] | undefined) ?? [];
    // An overlay that only changed other keys has no members of its own: start from the resolved team.
    setMembers(raw.length ? raw.map(m => ({ ...m, agent_ref: m.agent_ref.includes(":") ? m.agent_ref : `${ns}:${m.agent_ref}` }))
      : (r.value.team?.members ?? []).map(m => ({ id: m.id, agent_ref: m.agent_ref, count: m.count })));
    setEdges(r.value.team?.edges ?? []);
    setCulture(r.value.team?.culture ?? "");
    setMaxParallel(r.value.team?.max_parallel ?? 3);
    setJudge(r.value.team?.judge ?? "user");
  }, [listing]);

  // A global-search pick of a team (plan D4) opens it once the listing is in.
  useEffect(() => {
    if (!listing) return;
    const target = consumeAgentsTarget("teams");
    if (target?.ref) void open(target.ref);
  }, [listing, open]);

  const myAgents = useMemo(() => (listing?.agents ?? []).filter(a => a.namespace === "user" && a.issues.length === 0), [listing]);
  const allAgents = useMemo(() => (listing?.agents ?? []).filter(a => a.issues.length === 0), [listing]);
  const teams = useMemo(() => {
    const all = listing?.teams ?? [];
    // A user overlay that edits a module team in place is shown as that team.
    return all.filter(t => !(t.namespace === "user" && t.extends && all.some(b => b.ref === t.extends && b.id === t.id)));
  }, [listing]);

  const save = async () => {
    if (!detail?.team || !selected) return;
    setBusy(true);
    setIssues([]);
    const data = teamOverlay(selected, detail.raw, detail.editable, detail.team, { members, edges, culture, max_parallel: maxParallel, judge });
    const r = await saveSpec("teams", data);
    setBusy(false);
    if (!r.ok) { setIssues(r.issues); return; }
    setNotice("Saved. New runs of this team use it.");
    await refresh();
    await open(r.value.ref, true);
  };

  const doDeploy = async () => {
    if (!selected || !deploy.member || !deploy.agent) return;
    setBusy(true);
    setIssues([]);
    const r = await deploySpec(selected, deploy.member, deploy.agent);
    setBusy(false);
    if (!r.ok) { setIssues(r.issues); return; }
    setNotice(`Deployed ${deploy.agent} as ${deploy.member}.`);
    await refresh();
    await open(r.value.ref, true);
  };

  const resetOverlay = async () => {
    if (!detail?.editable || !selected) return;
    if (!window.confirm("Remove your changes to this team? The module's version is used again.")) return;
    const r = await deleteSpec("teams", String(detail.raw.id));
    if (!r.ok) { setIssues(r.issues); return; }
    const base = typeof detail.raw.extends === "string" ? detail.raw.extends : null;
    setNotice("Your changes were removed.");
    setSelected(null);
    setDetail(null);
    await refresh();
    if (base) await open(base, true);
  };

  const team = detail?.team;
  const ids = members.map(m => m.id);

  return (
    <div className="flex-1 overflow-y-auto p-4 lg:p-6">
      <div className="mx-auto grid w-full max-w-5xl gap-5 md:grid-cols-[14rem_1fr]">
        <nav aria-label="Teams" className="space-y-1">
          <h1 className="mb-2 text-sm font-semibold text-text">Teams</h1>
          {!listing && issues.length === 0 && <div className="text-xs text-muted">Loading teams…</div>}
          <BundleImport onInstalled={(ref) => { setNotice(`Imported ${ref}.`); void refresh().then(() => open(ref, true)); }} />
          {teams.map((t: SpecSummary) => (
            <button key={t.ref} type="button" onClick={() => void open(t.ref)}
              className={`block w-full rounded-md px-2.5 py-1.5 text-left text-xs ${selected && (selected === t.ref || editableRef(listing!, t.ref) === selected) ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"}`}>
              <span className="block truncate">{t.name}</span>
              <span className="font-mono text-[10px] text-faint">{t.ref}{t.issues.length ? " · has problems" : ""}</span>
            </button>
          ))}
        </nav>

        <div className="min-w-0 space-y-4">
          {issues.length > 0 && (
            <div role="alert" className="rounded-lg border border-yellow/40 bg-yellow/5 p-3 text-xs text-yellow">
              Not saved. The runtime found {issues.length === 1 ? "a problem" : "problems"}:
              <ul className="mt-1 list-disc pl-5 text-muted">{issues.map(i => <li key={i}>{i}</li>)}</ul>
            </div>
          )}
          {notice && <div role="status" className="text-xs text-green">{notice}</div>}
          {!detail && <p className="text-sm text-muted">Pick a team to see who is in it and how they work together.</p>}
          {detail && !team && <p className="text-sm text-muted">This team doesn't load: {detail.issues.join("; ")}</p>}

          {team && (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-text">{team.name}</h2>
                  <div className="text-[11px] text-muted">{team.loop} loop · delivers {team.deliverable === "answer" ? "an answer" : "an artifact"}{detail.editable ? " · your edited version" : ""}</div>
                  {team.flagged.length > 0 && <div className="mt-1 text-[11px] text-yellow">{team.flagged.join("; ")}</div>}
                </div>
                <TeamGraph team={team} />
              </div>

              <section aria-labelledby="t-members" className="space-y-2">
                <h3 id="t-members" className="text-sm font-semibold text-text">Members</h3>
                <table className="w-full text-xs">
                  <thead className="text-left text-[10px] uppercase tracking-wider text-faint">
                    <tr><th className="py-1">Slot</th><th>Agent</th><th>Runs on</th><th>Count</th><th /></tr>
                  </thead>
                  <tbody>
                    {members.map((m, i) => (
                      <tr key={m.id} className="border-t border-border/40">
                        <td className="py-1.5 font-mono text-text">{m.id}</td>
                        <td>
                          <select aria-label={`Agent for ${m.id}`} className={field} value={m.agent_ref}
                            onChange={e => setMembers(ms => ms.map((x, j) => j === i ? { ...x, agent_ref: e.target.value } : x))}>
                            {!allAgents.some(a => a.ref === m.agent_ref) && <option value={m.agent_ref}>{m.agent_ref}</option>}
                            {allAgents.map(a => <option key={a.ref} value={a.ref}>{a.name} ({a.ref})</option>)}
                          </select>
                        </td>
                        <td>
                          <select aria-label={`Runtime for ${m.id}`} className={field} value={m.runtime ?? "memex"}
                            onChange={e => pickRuntime(i, e.target.value as "memex" | HarnessRuntime)}>
                            <option value="memex">Memex</option>
                            <option value="claude-code">{HARNESS_LABEL["claude-code"]}</option>
                            <option value="codex">{HARNESS_LABEL.codex}</option>
                          </select>
                        </td>
                        <td>
                          <input aria-label={`Count for ${m.id}`} className={`${field} w-16`} value={String(m.count ?? 1)}
                            onChange={e => {
                              const v = e.target.value.trim();
                              const count = v === "auto" ? "auto" : Math.max(1, Number.parseInt(v, 10) || 1);
                              setMembers(ms => ms.map((x, j) => j === i ? { ...x, count } : x));
                            }} />
                        </td>
                        <td className="text-right">
                          <button type="button" aria-label={`Remove member ${m.id}`} className="text-faint hover:text-red"
                            onClick={() => { setMembers(ms => ms.filter((_, j) => j !== i)); setEdges(es => es.filter(e => e.from !== m.id && e.to !== m.id)); }}>×</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {asking && harness && (
                  <HarnessConsentDialog runtime={asking.runtime} notice={harness.harnesses[asking.runtime].notice}
                    onDecide={(allowed) => {
                      const { index, runtime } = asking;
                      setAsking(null);
                      if (!allowed) return;
                      setHarness((h) => h && ({ ...h, harnesses: { ...h.harnesses, [runtime]: { ...h.harnesses[runtime], consent: true } } }));
                      setMembers((ms) => ms.map((x, j) => j === index ? { ...x, runtime } : x));
                    }} />
                )}
                <button type="button" className={btn} onClick={() => {
                  const agent = allAgents.find(a => a.kind === "worker");
                  if (!agent) return;
                  let n = members.length + 1;
                  while (ids.includes(`member${n}`)) n += 1;
                  setMembers(ms => [...ms, { id: `member${n}`, agent_ref: agent.ref, count: 1 }]);
                }}>Add member</button>
              </section>

              <section aria-labelledby="t-edges" className="space-y-2">
                <h3 id="t-edges" className="text-sm font-semibold text-text">Edges</h3>
                <ul className="space-y-1 text-xs">
                  {edges.map((e, i) => (
                    <li key={`${e.from}-${e.kind}-${e.to}-${i}`} className="flex items-center gap-2">
                      <span className="font-mono text-text">{e.from}</span>
                      <span className="text-muted">{e.kind.replace("_", " ")}</span>
                      <span className="font-mono text-text">{e.to}</span>
                      <button type="button" aria-label={`Remove edge ${e.from} ${e.kind} ${e.to}`} className="ml-auto text-faint hover:text-red"
                        onClick={() => setEdges(es => es.filter((_, j) => j !== i))}>×</button>
                    </li>
                  ))}
                  {edges.length === 0 && <li className="text-faint">No edges.</li>}
                </ul>
                <div className="flex flex-wrap items-center gap-2">
                  <select aria-label="Edge from" className={field} value={newEdge.from} onChange={e => setNewEdge({ ...newEdge, from: e.target.value })}>
                    <option value="">from…</option>{ids.map(id => <option key={id}>{id}</option>)}
                  </select>
                  <select aria-label="Edge kind" className={field} value={newEdge.kind} onChange={e => setNewEdge({ ...newEdge, kind: e.target.value })}>
                    {EDGE_KINDS.map(k => <option key={k} value={k}>{k.replace("_", " ")}</option>)}
                  </select>
                  <select aria-label="Edge to" className={field} value={newEdge.to} onChange={e => setNewEdge({ ...newEdge, to: e.target.value })}>
                    <option value="">to…</option>{ids.map(id => <option key={id}>{id}</option>)}
                  </select>
                  <button type="button" className={btn} disabled={!newEdge.from || !newEdge.to || newEdge.from === newEdge.to}
                    onClick={() => { setEdges(es => [...es, newEdge]); setNewEdge({ from: "", to: "", kind: newEdge.kind }); }}>Add edge</button>
                </div>
              </section>

              <section aria-labelledby="t-culture" className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
                <h3 id="t-culture" className="sr-only">Culture and limits</h3>
                <label className="text-[11px] text-muted">Culture
                  <textarea rows={3} className={`${field} mt-1 w-full`} value={culture} onChange={e => setCulture(e.target.value)}
                    placeholder="How this team works: shared norms every member reads" />
                </label>
                <label className="text-[11px] text-muted">Parallel tasks
                  <input type="number" min={1} max={8} className={`${field} mt-1 block w-20`} value={maxParallel}
                    onChange={e => setMaxParallel(Math.min(8, Math.max(1, Number(e.target.value) || 1)))} />
                </label>
                <label className="text-[11px] text-muted">Who judges results
                  <select className={`${field} mt-1 block`} value={judge} onChange={e => setJudge(e.target.value)}>
                    <option value="user">You</option>
                    <option value="judge_agent">Judge agent (you decide when it can't)</option>
                  </select>
                </label>
              </section>

              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void save()} disabled={busy}
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-canvas hover:bg-accentdim disabled:opacity-50">Save team</button>
                {detail.editable && <button type="button" className={btn} onClick={() => void resetOverlay()}>Remove my changes</button>}
                <button type="button" className={btn} onClick={() => void downloadBundle(selected!).then((err) => err ? setIssues([err]) : setNotice("Exported."))}>Export .memexteam</button>
              </div>

              <section aria-labelledby="t-deploy" className="space-y-2 rounded-lg border border-border/60 p-3">
                <h3 id="t-deploy" className="text-sm font-semibold text-text">Deploy one of your agents</h3>
                {myAgents.length === 0 ? (
                  <p className="text-xs text-muted">You have no agents yet. Create one under Builds; it appears here once the runtime accepts it.</p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label="Agent to deploy" className={field} value={deploy.agent} onChange={e => setDeploy({ ...deploy, agent: e.target.value })}>
                      <option value="">agent…</option>{myAgents.map(a => <option key={a.ref} value={a.ref}>{a.name}</option>)}
                    </select>
                    <span className="text-xs text-muted">into</span>
                    <select aria-label="Member slot" className={field} value={deploy.member} onChange={e => setDeploy({ ...deploy, member: e.target.value })}>
                      <option value="">slot…</option>{team.members.map(m => <option key={m.id} value={m.id}>{m.id} ({m.role})</option>)}
                    </select>
                    <button type="button" className={btn} disabled={busy || !deploy.agent || !deploy.member} onClick={() => void doDeploy()}>Deploy</button>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
