/**
 * APPLY TO MEMEX — the bridge half of the visual builder (MEMEX_LOADOUT_PLAN.md B4).
 *
 * Turns the equipped grid into a plan via loadoutapply (which reuses the frozen
 * planApply semantics unchanged) and stages it in sections with their own buttons:
 *
 *  - Routing: validate BEFORE set — a refusal is shown by file path, never half-written.
 *    An unmatched MODEL routes ONLY through an explicit per-slot engine+model pick, which
 *    can be a model the user pulls right here. Gateway ids never enter routing.
 *  - Skills: the real skill is fetched from its GitHub repository at a pinned commit and
 *    installed behind one permission question per skill folder. A repo that bundles many
 *    skills is listed first and nothing is downloaded until the user picks.
 *  - Needs attention: items this build acquired earlier that are no longer where they
 *    were put. The user reinstalls from the recorded source, points at a new one, or
 *    picks another model.
 *  - Manual steps: TOOL/PLUGIN/ITEM items — the harness has no landing surface.
 *
 * This is the only place anything is acquired. Equipping an item downloads nothing.
 *
 * Routing is global (every agent and mode reads it), so it is never written on a press alone: Apply
 * and "Apply routing" first show the exact route changes, and only "Change routing" writes them
 * (plan A4).
 *
 * One **Apply** bar sits above everything: it says what applying will do, runs routing
 * and then skills in one press, and points at whatever needs the user's own choice. The
 * sections below stay for choosing models and sources. The bar is rendered into
 * `barHost` (pinned under the agent header by LoadoutView), or inline when there is none.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { desktop, isDesktop } from "../../lib/desktop";
import type { RoutingConfig, RoutingIssue } from "../../../electron/routing-config";
import { skillSlug, type EngineModel } from "../../lib/buildsheet";
import type { Catalog } from "../../lib/catalog";
import { availabilityOf } from "../../lib/acquired";
import type { AcquiredRecord } from "../../lib/deck-format";
import { planLoadout } from "../../lib/loadoutapply";
import { parseRepoRef, type RepoRef } from "../../lib/repoRef";
import { ACQUIRED_CHANGED_EVENT, useAcquired } from "../../lib/useAcquired";
import type { LoadoutState } from "../../lib/loadout";

const card = "rounded-lg border border-border/60 bg-surface2/30 p-3";
const btn = "rounded border border-accent/60 px-2 py-1 text-[10px] uppercase tracking-wider text-accent disabled:opacity-40";
const input = "min-w-0 flex-1 rounded border border-border/60 bg-canvas px-2 py-0.5 text-[10px] text-text placeholder:text-faint focus:border-accent focus:outline-none";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Bridge = NonNullable<ReturnType<typeof desktop>>;
type Listing = { repo: string; sha: string; skills: Array<{ dir: string; name: string; fileCount: number }> };

interface SkillRow {
  phase: "idle" | "listing" | "choose" | "installing" | "done" | "none" | "error";
  message: string;
  listing?: Listing;
  picks: string[];
}
const IDLE: SkillRow = { phase: "idle", message: "", picks: [] };

interface Props {
  catalog: Catalog;
  state: LoadoutState;
  /** What this build has acquired and from where; enables the "needs attention" recovery. */
  ledger?: Record<string, AcquiredRecord>;
  /** Called when something is acquired, so the build can remember where it came from. */
  onAcquired?: (itemId: string, record: AcquiredRecord) => void;
  /** Where to render the Apply bar. `undefined`: inline at the top of this card. `null`: host not mounted yet. */
  barHost?: HTMLElement | null;
}

export function LoadoutApply({ catalog, state, ledger, onAcquired, barHost }: Props) {
  const [table, setTable] = useState<RoutingConfig | null>(null);
  const [engineModels, setEngineModels] = useState<EngineModel[]>([]);
  const [engineDescs, setEngineDescs] = useState<Array<{ id: string; kind: string; baseUrl?: string }>>([]);
  const [overrides, setOverrides] = useState<Record<string, EngineModel>>({});
  const [bridgeNote, setBridgeNote] = useState<string | null>(
    isDesktop() ? null : "Apply needs the Memex Desktop bridge — run inside the app.",
  );
  const [routingIssues, setRoutingIssues] = useState<RoutingIssue[]>([]);
  const [routingStatus, setRoutingStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [skillRows, setSkillRows] = useState<Record<string, SkillRow>>({});
  const [sourceText, setSourceText] = useState<Record<string, string>>({});
  const [pullTag, setPullTag] = useState<Record<string, string>>({});
  const [pulling, setPulling] = useState<string | null>(null);
  const [pullStatus, setPullStatus] = useState<Record<string, string>>({});
  const [barNote, setBarNote] = useState("");
  const { env, refresh } = useAcquired();

  const loadEngines = useCallback(async (bridge: Bridge) => {
    const descs = await bridge.engines.list();
    const rows: EngineModel[] = [];
    for (const d of descs) {
      for (const m of await bridge.engines.models(d.id)) rows.push({ engine: d.id, model: m.model });
    }
    setEngineDescs(descs as Array<{ id: string; kind: string; baseUrl?: string }>);
    setEngineModels(rows);
    return rows;
  }, []);

  useEffect(() => {
    if (!isDesktop()) return;
    const bridge = desktop();
    if (!bridge) return;
    let alive = true;
    (async () => {
      try {
        const rs = await bridge.routing.get();
        await loadEngines(bridge);
        if (!alive) return;
        setTable(rs.routing);
        setBridgeNote(null);
      } catch (e) {
        if (alive) setBridgeNote("Bridge load failed: " + msg(e));
      }
    })();
    return () => { alive = false; };
  }, [loadEngines]);

  const plan = useMemo(
    () => (table ? planLoadout(catalog, state, table, engineModels, overrides) : null),
    [catalog, state, table, engineModels, overrides],
  );

  const stamp = () => new Date().toISOString();
  const changed = () => { refresh(); window.dispatchEvent(new Event(ACQUIRED_CHANGED_EVENT)); };

  // ── Routing ────────────────────────────────────────────────────────────────
  /** Waiting for the user to confirm a global routing change; "all" also runs skills afterwards. */
  const [routingConfirm, setRoutingConfirm] = useState<null | "single" | "all">(null);
  const applyRouting = async (): Promise<boolean> => {
    const bridge = desktop();
    if (!plan || !bridge) return false;
    let wrote = false;
    setBusy(true);
    setRoutingIssues([]);
    setRoutingStatus("");
    try {
      const issues = await bridge.routing.validate(plan.next);
      if (issues.length) {
        setRoutingIssues(issues); // refused before set() — nothing was written
      } else {
        const res = await bridge.routing.set(plan.next);
        if (!res.ok) setRoutingIssues(res.issues);
        else {
          setTable(res.routing);
          setRoutingStatus(`Applied ${plan.changes.length} route${plan.changes.length === 1 ? "" : "s"}.`);
          // Remember where each model lives now, so it can be noticed if it goes away.
          for (const c of plan.changes) onAcquired?.(c.item.repo, { kind: "model", engine: c.to.engine, model: c.to.model, at: stamp() });
          changed();
          wrote = true;
        }
      }
    } catch (e) {
      setRoutingStatus("Write refused: " + msg(e));
    }
    setBusy(false);
    return wrote;
  };

  const pickOverride = (slot: string, value: string) => {
    const next = { ...overrides };
    if (!value) delete next[slot];
    else {
      const i = value.indexOf(" "); // engine ids never contain spaces; models may
      next[slot] = { engine: value.slice(0, i), model: value.slice(i + 1) };
    }
    setOverrides(next);
    setRoutingIssues([]);
    setRoutingStatus("");
  };

  // ── Pulling a model ────────────────────────────────────────────────────────
  const ollamaLane = engineDescs.find(d => d.kind === "ollama" && d.baseUrl);
  const pull = async (slot: string, itemRepo: string) => {
    const bridge = desktop();
    const tag = (pullTag[slot] ?? "").trim();
    if (!bridge || !ollamaLane?.baseUrl || !tag) return;
    setPulling(slot);
    setPullStatus(s => ({ ...s, [slot]: `Pulling ${tag} — this can take a while…` }));
    try {
      const res = await bridge.localLlm.pullModel(ollamaLane.baseUrl, tag);
      if (!res.ok) { setPullStatus(s => ({ ...s, [slot]: `Pull failed: ${res.error ?? "unknown error"}` })); return; }
      const rows = await loadEngines(bridge);
      // The engine may list the tag as given or with a default ":latest".
      const served = rows.find(r => r.engine === ollamaLane.id && (r.model === tag || r.model === `${tag}:latest`));
      if (!served) { setPullStatus(s => ({ ...s, [slot]: `Pulled ${tag}, but the engine does not list it yet. Refresh and pick it.` })); return; }
      setOverrides(o => ({ ...o, [slot]: served }));
      onAcquired?.(itemRepo, { kind: "model", engine: served.engine, model: served.model, at: stamp() });
      setPullStatus(s => ({ ...s, [slot]: `Pulled ${served.model} and selected it. Apply routing to use it.` }));
      changed();
    } catch (e) {
      setPullStatus(s => ({ ...s, [slot]: `Pull failed: ${msg(e)}` }));
    } finally { setPulling(null); }
  };

  // ── Skills ─────────────────────────────────────────────────────────────────
  const setRow = (slug: string, patch: Partial<SkillRow>) =>
    setSkillRows(rows => ({ ...rows, [slug]: { ...(rows[slug] ?? IDLE), ...patch } }));

  const installOne = async (bridge: Bridge, itemRepo: string, slug: string, listing: Listing, dir: string, name: string, multi: boolean) => {
    const folder = multi ? `${slug}--${skillSlug(name)}` : slug;
    const fetched = await bridge.skillRepo.fetch(listing.repo, listing.sha, dir);
    if (!fetched.ok) return { ok: false as const, reason: fetched.reason };
    const done = await bridge.skillRepo.install({ slug: folder, files: fetched.files, source: { repo: listing.repo, sha: listing.sha, dir } });
    if (!done.ok) return { ok: false as const, reason: done.reason };
    onAcquired?.(itemRepo, { kind: "skill", repo: listing.repo, sha: listing.sha, dir, folder, at: stamp() });
    const skipped = fetched.skipped.length ? ` Skipped: ${fetched.skipped.join(", ")}.` : "";
    return { ok: true as const, text: `${name}: ${done.written.length} file${done.written.length === 1 ? "" : "s"} from ${listing.repo}@${listing.sha.slice(0, 7)}${done.replaced ? " (replaced the existing folder)" : ""}.${skipped}` };
  };

  /** List the source, then install it — or stop and ask when it bundles several skills. */
  const startSkill = async (itemRepo: string, slug: string, source?: RepoRef) => {
    const bridge = desktop();
    if (!bridge) return;
    const repo = source?.repo ?? itemRepo;
    setRow(slug, { phase: "listing", message: `Looking in ${repo}…`, listing: undefined, picks: [] });
    try {
      const listed = await bridge.skillRepo.list(repo);
      if (!listed.ok) { setRow(slug, { phase: "error", message: listed.reason }); return; }
      const listing: Listing = { repo: listed.repo, sha: listed.sha, skills: listed.skills };
      if (listed.skills.length === 0) {
        setRow(slug, { phase: "none", message: `${repo} has no SKILL.md, so there is no skill to install from it.` });
        return;
      }
      let target = listed.skills;
      if (source?.hasDir) {
        target = listed.skills.filter(s => s.dir === source.dir);
        if (target.length === 0) { setRow(slug, { phase: "error", message: `${repo} has no skill at “${source.dir}”.` }); return; }
      }
      if (target.length > 1) {
        setRow(slug, { phase: "choose", listing: { ...listing, skills: target }, picks: [], message: `${repo} bundles ${target.length} skills. Choose which to install — nothing is downloaded until you do.` });
        return;
      }
      setRow(slug, { phase: "installing", message: `Installing from ${repo}…` });
      const r = await installOne(bridge, itemRepo, slug, listing, target[0]!.dir, target[0]!.name, false);
      setRow(slug, r.ok ? { phase: "done", message: r.text } : { phase: "error", message: r.reason });
      if (r.ok) changed();
    } catch (e) {
      setRow(slug, { phase: "error", message: msg(e) });
    }
  };

  const installPicked = async (itemRepo: string, slug: string) => {
    const bridge = desktop();
    const row = skillRows[slug];
    if (!bridge || !row?.listing || row.picks.length === 0) return;
    setRow(slug, { phase: "installing", message: "Installing…" });
    const lines: string[] = [];
    let failed = "";
    for (const dir of row.picks) {
      const s = row.listing.skills.find(k => k.dir === dir)!;
      const r = await installOne(bridge, itemRepo, slug, row.listing, dir, s.name, true);
      if (r.ok) lines.push(r.text); else { failed = r.reason; break; }
    }
    setRow(slug, failed ? { phase: "error", message: `${failed}${lines.length ? ` (installed before that: ${lines.join(" ")})` : ""}` } : { phase: "done", message: lines.join(" ") });
    if (lines.length) changed();
  };

  const togglePick = (slug: string, dir: string) => {
    const row = skillRows[slug];
    if (!row) return;
    setRow(slug, { picks: row.picks.includes(dir) ? row.picks.filter(d => d !== dir) : [...row.picks, dir] });
  };

  const useSource = (itemRepo: string, slug: string) => {
    const parsed = parseRepoRef(sourceText[slug] ?? "");
    if (!parsed.ok) { setRow(slug, { phase: "error", message: parsed.reason }); return; }
    void startSkill(itemRepo, slug, parsed.ref);
  };

  const skillNeeds = (repo: string, slotItemSlot: string) => availabilityOf(catalog, slotItemSlot, repo, env, ledger);
  // Only items never acquired are fetched in bulk. A missing one comes back through the
  // Needs attention panel, from its recorded source or one the user names.
  const pendingSkills = plan ? plan.skills.filter(sk => skillNeeds(sk.item.repo, sk.item.slot) === "not-acquired") : [];
  const installAll = async () => {
    setBusy(true);
    for (const sk of pendingSkills) await startSkill(sk.item.repo, sk.slug);
    setBusy(false);
  };

  // ── The Apply bar ──────────────────────────────────────────────────────────
  const missingSkills = plan ? plan.skills.filter(sk => skillNeeds(sk.item.repo, sk.item.slot) === "missing") : [];
  const missingModels = plan ? plan.unmatched.filter(u => availabilityOf(catalog, u.item.slot, u.item.repo, env, ledger) === "missing") : [];
  const attention = missingSkills.length + missingModels.length;
  // The planner lists a route even when the table already holds it; only a real change
  // is something Apply would do, so only those count.
  const toRoute = plan ? plan.changes.filter(c => !(c.from && c.from.engine === c.to.engine && c.from.model === c.to.model)).length : 0;
  const toFetch = pendingSkills.length;
  const needChoice = plan ? plan.unmatched.filter(u => u.slot && availabilityOf(catalog, u.item.slot, u.item.repo, env, ledger) !== "missing").length : 0;
  const manualSteps = plan?.checklist.length ?? 0;
  const nothingToRun = toRoute === 0 && toFetch === 0;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const jump = (testId: string) => document.querySelector(`[data-testid="${testId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });

  const applyAll = async (routingConfirmed = false) => {
    setBarNote("");
    if (toRoute > 0 && !routingConfirmed) { setRoutingConfirm("all"); return; }
    const parts: string[] = [];
    if (toRoute > 0) {
      const ok = await applyRouting();
      parts.push(ok ? `routed ${plural(toRoute, "model")}` : "routing was not written (see Routing below)");
    }
    if (toFetch > 0) {
      await installAll();
      parts.push("skills: results are listed under Skills below");
    }
    setBarNote(parts.join(" · "));
  };

  const linkBtn = "text-[11px] underline decoration-dotted underline-offset-2 hover:decoration-solid";
  const routeChanges = plan ? plan.changes.filter(c => !(c.from && c.from.engine === c.to.engine && c.from.model === c.to.model)) : [];
  const confirmBox = routingConfirm && (
    <div role="alertdialog" aria-label="Confirm routing change" data-testid="routing-confirm"
      className="mt-2 w-full rounded-lg border border-yellow/40 bg-yellow/5 p-2.5 text-xs text-text">
      <div className="font-medium">This changes routing for every agent and mode, not just this build:</div>
      <ul className="mt-1 list-disc pl-5 text-[11px] text-muted">
        {routeChanges.map(c => (
          <li key={c.slot}><span className="font-mono">{c.slot}</span>: {c.from ? `${c.from.model} → ` : ""}{c.to.model} on {c.to.engine}</li>
        ))}
      </ul>
      <div className="mt-2 flex gap-2">
        <button data-testid="routing-confirm-yes" className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-canvas hover:bg-accentdim"
          onClick={() => { const mode = routingConfirm; setRoutingConfirm(null); void (mode === "all" ? applyAll(true) : applyRouting()); }}>Change routing</button>
        <button data-testid="routing-confirm-no" className="rounded-md border border-border/60 px-2.5 py-1 text-xs text-muted hover:text-text"
          onClick={() => {
            const mode = routingConfirm;
            setRoutingConfirm(null);
            if (mode === "all" && toFetch > 0) void installAll().then(() => setBarNote("routing left as it was · skills: results are listed under Skills below"));
            else setBarNote("Routing left as it was.");
          }}>Keep current routing</button>
      </div>
    </div>
  );
  const bar = (
    <div data-testid="apply-bar" className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-accent/30 bg-surface/95 px-3 py-2 shadow-lg shadow-black/30 backdrop-blur">
      <button
        data-testid="apply-all"
        onClick={() => void applyAll()}
        disabled={!plan || busy || nothingToRun}
        className="rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-canvas hover:bg-accentdim disabled:opacity-40"
      >
        {busy ? "Applying…" : "Apply"}
      </button>
      <div data-testid="apply-bar-summary" className="min-w-0 flex-1 text-xs text-text">
        {!plan ? (
          <span className="text-muted">{bridgeNote ? "Not available here — see below." : "Reading this machine…"}</span>
        ) : nothingToRun ? (
          <span className="text-muted">Nothing to apply right now.</span>
        ) : (
          <>
            <span className="text-faint">Will </span>
            {[toRoute > 0 && `route ${plural(toRoute, "model")}`, toFetch > 0 && `fetch ${plural(toFetch, "skill")} from GitHub`].filter(Boolean).join(" and ")}
          </>
        )}
        {barNote && <span data-testid="apply-bar-status" className="ml-2 text-green">· {barNote}</span>}
      </div>
      {plan && (needChoice > 0 || attention > 0 || manualSteps > 0) && (
        <div data-testid="apply-bar-blockers" className="flex flex-wrap items-center gap-x-3 text-[11px]">
          {needChoice > 0 && <button onClick={() => jump("section-routing")} className={`${linkBtn} text-yellow`}>{plural(needChoice, "model")} need{needChoice === 1 ? "s" : ""} your choice ↓</button>}
          {attention > 0 && <button onClick={() => jump("needs-attention")} className={`${linkBtn} text-yellow`}>⚠ {attention} need{attention === 1 ? "s" : ""} attention ↓</button>}
          {manualSteps > 0 && <button onClick={() => jump("section-checklist")} className={`${linkBtn} text-muted`}>{plural(manualSteps, "manual step")} ↓</button>}
        </div>
      )}
      {confirmBox}
    </div>
  );
  const barNode = barHost === undefined ? bar : barHost ? createPortal(bar, barHost) : null;

  if (!plan) {
    return (
      <div className={card}>
        {barNode}
        <div className="text-xs font-semibold tracking-wide text-text">APPLY TO MEMEX</div>
        <div className="mt-2 text-[10px] text-faint">{bridgeNote ?? "Loading routing table and engines…"}</div>
      </div>
    );
  }


  const sourceBox = (itemRepo: string, slug: string, autoFocus = false) => (
    <div className="mt-1 flex items-center gap-1.5">
      <input
        data-testid={`skill-source-${slug}`}
        aria-label={`New source for ${itemRepo}`}
        autoFocus={autoFocus}
        value={sourceText[slug] ?? ""}
        onChange={e => setSourceText(t => ({ ...t, [slug]: e.target.value }))}
        placeholder="owner/repo or a github.com link to the skill"
        className={input}
      />
      <button data-testid={`skill-source-go-${slug}`} onClick={() => useSource(itemRepo, slug)} disabled={!(sourceText[slug] ?? "").trim() || skillRows[slug]?.phase === "listing"} className={btn}>Use this source</button>
    </div>
  );

  const rowStatus = (slug: string, itemRepo: string, withSource = true) => {
    const row = skillRows[slug];
    if (!row || row.phase === "idle") return null;
    const tone = row.phase === "error" || row.phase === "none" ? "text-red" : row.phase === "done" ? "text-green" : "text-muted";
    return (
      <div data-testid={`skill-row-${slug}`} data-phase={row.phase} className="mt-0.5">
        <div className={`text-[10px] ${tone}`}>{row.message}</div>
        {row.phase === "choose" && row.listing && (
          <div className="mt-1 space-y-0.5">
            {row.listing.skills.map(s => (
              <label key={s.dir} className="flex cursor-pointer items-center gap-1.5 text-[10px] text-text">
                <input data-testid={`skill-pick-${slug}-${s.dir || "root"}`} type="checkbox" checked={row.picks.includes(s.dir)} onChange={() => togglePick(slug, s.dir)} className="accent-accent" />
                {s.name} <span className="text-faint">{s.fileCount} file{s.fileCount === 1 ? "" : "s"}</span>
              </label>
            ))}
            <button data-testid={`skill-install-picked-${slug}`} onClick={() => void installPicked(itemRepo, slug)} disabled={row.picks.length === 0} className={`${btn} mt-1`}>
              Install {row.picks.length || ""} selected
            </button>
          </div>
        )}
        {withSource && (row.phase === "error" || row.phase === "none") && sourceBox(itemRepo, slug)}
      </div>
    );
  };

  return (
    <div className={card}>
      {barNode}
      <div className="text-xs font-semibold tracking-wide text-text mb-2">
        DETAILS <span className="text-muted font-normal">— choose models and skill sources here; the Apply bar runs them</span>
      </div>

      {attention > 0 && (
        <div data-testid="needs-attention" className="mb-3 rounded border border-yellow/40 bg-yellow/5 p-2">
          <div className="text-[10px] uppercase tracking-wider text-yellow">Needs attention — {attention} item{attention === 1 ? "" : "s"} no longer where {attention === 1 ? "it was" : "they were"} put</div>
          {missingSkills.map(sk => {
            const rec = ledger?.[sk.item.repo];
            const from = rec?.kind === "skill" ? rec : null;
            return (
              <div key={sk.slug} data-testid={`attention-${sk.slug}`} className="mt-1.5 text-xs text-text">
                <div>{sk.item.name} <span className="text-faint">— installed from {from?.repo ?? sk.item.repo}{from?.dir ? `/${from.dir}` : ""}, folder <span className="font-mono">{from?.folder ?? sk.slug}</span> is gone</span></div>
                <div className="mt-1 flex items-center gap-1.5">
                  <button
                    data-testid={`skill-reinstall-${sk.slug}`}
                    onClick={() => void startSkill(sk.item.repo, sk.slug, from ? { repo: from.repo, dir: from.dir, hasDir: from.dir !== "" } : undefined)}
                    disabled={skillRows[sk.slug]?.phase === "listing" || skillRows[sk.slug]?.phase === "installing"}
                    className={btn}
                  >
                    Reinstall from {from?.repo ?? sk.item.repo}
                  </button>
                </div>
                {sourceBox(sk.item.repo, sk.slug)}
                {rowStatus(sk.slug, sk.item.repo, false)}
              </div>
            );
          })}
          {missingModels.map(u => {
            const rec = ledger?.[u.item.repo];
            const was = rec?.kind === "model" ? `${rec.engine}/${rec.model}` : null;
            return (
              <div key={u.item.repo + (u.slot ?? "")} data-testid={`attention-${u.slot ?? u.item.repo}`} className="mt-1.5 text-xs text-text">
                {u.item.name} <span className="text-faint">— was {was ?? "served"}; no configured engine lists it now. Pick another model or pull a tag in the Routing section below.</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="mb-3" data-testid="section-routing">
        <div className="text-[10px] uppercase tracking-wider text-muted mb-1">Routing</div>
        {plan.changes.length === 0 && plan.unmatched.length === 0 && (
          <div className="text-[10px] text-faint">No MODEL rows to write.</div>
        )}
        {plan.changes.map(c => (
          <div key={c.slot} data-testid={`change-${c.slot}`} className="text-xs text-text">
            {c.item.name} → {c.slot}:{" "}
            <span className="text-muted">{c.from ? `${c.from.engine}/${c.from.model}` : "unset"}</span>
            {" → "}
            <span className="text-accent">{c.to.engine}/{c.to.model}</span>
          </div>
        ))}
        {plan.unmatched.map(u => (
          <div key={u.item.repo + (u.slot ?? "")} data-testid={u.slot ? `unmatched-${u.slot}` : undefined} className="mb-1">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-yellow">
                {u.item.name} — no configured engine serves <span className="font-mono">{u.item.repo}</span>
              </span>
              {u.slot && (
                <select
                  aria-label={`engine+model for ${u.slot}`}
                  className="bg-canvas border border-border/60 rounded px-1 py-0.5 text-[10px] text-text"
                  value={overrides[u.slot] ? `${overrides[u.slot].engine} ${overrides[u.slot].model}` : ""}
                  onChange={e => pickOverride(u.slot as string, e.target.value)}
                >
                  <option value="">— leave unrouted —</option>
                  {engineModels.map(m => <option key={`${m.engine} ${m.model}`} value={`${m.engine} ${m.model}`}>{m.model} ({m.engine})</option>)}
                </select>
              )}
            </div>
            {u.slot && ollamaLane && (
              <div className="mt-1 flex items-center gap-1.5">
                <input
                  data-testid={`pull-tag-${u.slot}`}
                  aria-label={`Ollama tag to pull for ${u.slot}`}
                  value={pullTag[u.slot] ?? ""}
                  onChange={e => setPullTag(t => ({ ...t, [u.slot as string]: e.target.value }))}
                  placeholder="or pull a model, e.g. qwen3:14b"
                  className={input}
                />
                <button data-testid={`pull-${u.slot}`} onClick={() => void pull(u.slot as string, u.item.repo)} disabled={pulling !== null || !(pullTag[u.slot] ?? "").trim()} className={btn}>
                  {pulling === u.slot ? "Pulling…" : "Pull"}
                </button>
              </div>
            )}
          </div>
        ))}
        {Object.entries(pullStatus).map(([slot, text]) => (
          <div key={slot} data-testid={`pull-status-${slot}`} className="text-[10px] text-muted">{text}</div>
        ))}
        {plan.unmatched.filter(u => !u.slot).map(u => (
          <div key={u.item.repo} className="text-[10px] text-faint">{u.item.name}: MODEL outside Core/Belt has no routing row.</div>
        ))}
        {routingIssues.map(i => (
          <div key={i.path + i.message} data-testid="routing-issue" className="text-[10px] text-red">
            {i.path}: {i.message}
          </div>
        ))}
        {routingStatus && <div data-testid="routing-status" className="text-[10px] text-green">{routingStatus}</div>}
        <button
          data-testid="apply-routing"
          onClick={() => setRoutingConfirm("single")}
          disabled={busy || !plan.changes.length}
          className={`mt-1 ${btn}`}
        >
          Apply routing
        </button>
        <div data-testid="roster-tie" className="mt-2 text-[10px] text-faint">
          The seven Pioneer roles — <span className="text-muted">coder · architect · devops · researcher · analyst · verifier · coordinator</span> — keep their own rows in the routing table; this card writes <span className="font-mono">default</span> (“Everything else”) and the belt slots.
        </div>
      </div>

      <div className="mb-3" data-testid="section-skills">
        <div className="text-[10px] uppercase tracking-wider text-muted mb-1">Skills</div>
        {plan.skills.length === 0 && <div className="text-[10px] text-faint">No SKILL items equipped.</div>}
        {plan.skills.map(sk => {
          const a = skillNeeds(sk.item.repo, sk.item.slot);
          return (
            <div key={sk.slug} data-testid={`skill-${sk.slug}`} className="text-xs text-text">
              {sk.item.name}{" "}
              <span className="text-faint">
                {a === "ready" ? "— installed" : a === "missing" ? "— missing (see above)" : `— will be fetched from ${sk.item.repo}`}
              </span>
              {a !== "missing" && rowStatus(sk.slug, sk.item.repo)}
            </div>
          );
        })}
        <button
          data-testid="apply-skills"
          onClick={() => void installAll()}
          disabled={busy || pendingSkills.length === 0}
          className={`mt-1 ${btn}`}
        >
          Fetch &amp; install skills
        </button>
        <div className="mt-1 text-[10px] text-faint">Skills are downloaded from GitHub only when you press this, at the repository's current commit, and each skill folder asks permission once.</div>
      </div>

      <div data-testid="section-checklist">
        <div className="text-[10px] uppercase tracking-wider text-muted mb-1">Manual steps</div>
        {plan.checklist.length === 0 && <div className="text-[10px] text-faint">Nothing left over.</div>}
        {plan.checklist.map(c => (
          <div key={c.item.slot + c.item.repo} data-testid={`manual-${c.item.repo}`} className="text-[10px] text-muted">
            <a href={c.item.url} target="_blank" rel="noreferrer" className="text-accent">{c.item.name}</a> — {c.action}
          </div>
        ))}
      </div>
    </div>
  );
}
