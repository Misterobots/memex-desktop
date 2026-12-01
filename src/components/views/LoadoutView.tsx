/**
 * Loadout — the visual builder (MEMEX_LOADOUT_PLAN.md B1–B4 + visual passes).
 *
 * Pass 3 (owner: "resemble a character builder in more modern MMO and adventure
 * games, but with our loadout settings/features"): three-zone builder staging.
 * Center is a PAPER-DOLL stage — the eleven gear sockets arranged anatomically
 * around a reactive abstract avatar (persona monogram hex, an equipped/14
 * progress ring, ring hue following the Core Model's rarity); no drawn figure,
 * nothing invented. Left is the ARMORY: plane chips + BACKPACK, an internally
 * scrolling tile area, and a details dock that compares a hovered item against
 * what is equipped (▲/▼ deltas computed from the catalog's own stat maps).
 * Right is THE BUILD (radar + stat bars), the CREW strip and DEPLOY; a BUILD
 * RATING display composite (mean of core-axis pool %, labeled as ours) sits in
 * the crest. Slot cells, pick/lift, BIS and pulse math carry over from pass 2 —
 * all equip transitions remain pure functions in src/lib/loadout.ts;
 * import/export stays gone (the 2026-10-02 pivot).
 */
import { Jargon } from "../shared/Jargon";
import { useEffect, useMemo, useRef, useState } from "react";
import { loadCatalog, itemUrl, type Catalog, type CatalogItem } from "../../lib/catalog";
import {
  emptyLoadout, equip, equipBelt, equipFromStash, freeBeltFrame,
  itemById, monogram, rarityClass, equippedCount, stashItem, stashKey, toggleStash,
  type LoadoutState,
} from "../../lib/loadout";
import {
  bestPerSlot, beltRecommendations, computeTotals, maxPools, radarGeometry, scoreDirections, statRows,
  STATS_TO_CORE,
  type Pools, type Totals,
} from "../../lib/buildstats";
import { LoadoutApply } from "./LoadoutApply";
import { buildFromLoadout, loadoutFromBuild, type AcquiredRecord, type AgentBuild } from "../../lib/deck";
import { availabilityOf, summarize, AVAILABILITY_LABEL, type Availability } from "../../lib/acquired";
import { useAcquired } from "../../lib/useAcquired";
import { withLocalModels } from "../../lib/local-models";
import { PioneerEmblem, PIONEER_SEATS } from "../swarm/pioneerArt";

/** The Pioneer a build speaks for. A draft with no seat is the coordinator hub — the Memex mark. */
export const seatOf = (seat?: string | null) => PIONEER_SEATS.find(s => s.key === seat) ?? PIONEER_SEATS[0]!;

const card = "rounded-lg border border-border/60 bg-surface2/30 p-3";
const HEX = "polygon(50% 0%, 93% 25%, 93% 75%, 50% 100%, 7% 75%, 7% 25%)";
const CHAMFER = "polygon(4px 0, 100% 0, 100% calc(100% - 4px), calc(100% - 4px) 100%, 0 100%, 0 4px)";

/** Glow hexes mirroring RARITY_CLASS's Memex signal colors (loadout.ts) —
 *  same hues, expressed as box-shadow depth instead of new palette tokens. */
export const RARITY_GLOW: Record<string, string> = {
  common: "#5b5b66", magic: "#9580ff", rare: "#34d399",
  legendary: "#e0b341", unique: "#00cca8", mythic: "#f06d6d",
};
const glow = (rarity: string, strength = 1) => {
  const hex = RARITY_GLOW[rarity] ?? RARITY_GLOW.common;
  const a = Math.round(0.16 * strength * 255).toString(16).padStart(2, "0");
  return `0 0 12px ${hex}${a}, inset 0 0 6px ${hex}${a}`;
};

/** item.stats key -> the friendly axis name (core via the ported alias map;
 *  "reach" is labeled as such because it feeds sec.compatibility, not a core). */
function statKeyLabel(catalog: Catalog, k: string): string {
  if (k === "reach") return "Reach";
  const core = STATS_TO_CORE[k];
  if (core && catalog.statAxes.core[core]?.label) return catalog.statAxes.core[core].label as string;
  if (catalog.statAxes.secondary[k]?.label) return catalog.statAxes.secondary[k].label as string;
  return k;
}

/**
 * Slot line-art, keyed by the catalog's slot.icon vocabulary (blade, crown,
 * gauntlet…) — the same data the original's art was keyed on, drawn in the
 * app's stroke style instead of the viking render.
 */
function SlotIcon({ icon, size = 15 }: { icon: string; size?: number }) {
  const shape =
    icon === "blade" ? <path d="M8 1.5 L9.8 9 L8 14.5 L6.2 9 Z M4.5 9.5 H11.5" /> :
    icon === "amulet" ? <><path d="M5 2 L8 6.2 L11 2" /><circle cx="8" cy="9.6" r="3.1" /></> :
    icon === "crown" ? <path d="M2.5 12.5 L4.2 5.5 L8 9 L11.8 5.5 L13.5 12.5 Z" /> :
    icon === "book" ? <><path d="M8 4.2 C6.5 3 4.2 2.8 2.2 3.4 V12.8 C4.2 12.2 6.5 12.4 8 13.6 C9.5 12.4 11.8 12.2 13.8 12.8 V3.4 C11.8 2.8 9.5 3 8 4.2 Z" /><path d="M8 4.2 V13.6" /></> :
    icon === "shield" ? <path d="M8 1.8 L13.5 4 V8.4 C13.5 11.7 10.9 13.8 8 14.5 C5.1 13.8 2.5 11.7 2.5 8.4 V4 Z" /> :
    icon === "ring" ? <><circle cx="8" cy="10" r="3.8" /><path d="M6.6 3.4 L8 1.5 L9.4 3.4 L8 5.2 Z" /></> :
    icon === "gauntlet" ? <><path d="M4.2 7.6 H11.8 V14 H4.2 Z" /><path d="M5.8 7.6 V5 M8 7.6 V4 M10.2 7.6 V5 M4.2 10.8 H11.8" /></> :
    icon === "hex" ? <path d="M8 1.6 L13.5 4.8 V11.2 L8 14.4 L2.5 11.2 V4.8 Z" /> :
    icon === "boot" ? <path d="M4.6 2 V9.6 C4.6 11.9 6 13.4 8.4 13.4 H13.4 V11.2 C13.4 10.1 12.7 9.5 11.4 9.1 L8.1 7.9 V2 Z" /> :
    icon === "link" ? <><path d="M6.5 9.5 L9.5 6.5" /><path d="M8.5 4.5 L9.8 3.2 A2.9 2.9 0 0 1 13.9 7.3 L12.6 8.6" /><path d="M7.5 11.5 L6.2 12.8 A2.9 2.9 0 0 1 2.1 8.7 L3.4 7.4" /></> :
    icon === "belt" ? <><path d="M1.6 6.6 H14.4 V10.4 H1.6 Z" /><rect x="6.5" y="7.2" width="3" height="2.6" /><path d="M4.6 6.6 V10.4 M11.4 6.6 V10.4" /></> :
    <path d="M8 2.5 L13.5 8 L8 13.5 L2.5 8 Z" />;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      {shape}
    </svg>
  );
}

/** Anatomical placement of the eleven gear sockets on the paper doll (3-col ×
 *  5-row grid; the avatar occupies r2–3 center). Keyed by catalog slot id. */
const DOLL_POS: Record<string, { c: number; r: number }> = {
  helm: { c: 2, r: 1 },
  weapon: { c: 1, r: 2 }, amulet: { c: 3, r: 2 },
  chest: { c: 1, r: 3 }, knowledge: { c: 3, r: 3 },
  gloves: { c: 1, r: 4 }, ring1: { c: 2, r: 4 }, ring2: { c: 3, r: 4 },
  boots: { c: 1, r: 5 }, integrations: { c: 2, r: 5 }, defense: { c: 3, r: 5 },
};

/** The stat theater as a dial: core axes vs the 100% ring, cost inverted by
 *  inheritance (radarGeometry consumes statRows, which already inverts it). */
function RadarDial({ catalog, pools, totals }: { catalog: Catalog; pools: Pools; totals: Totals }) {
  const g = radarGeometry(catalog, pools, totals);
  const value = g.vertices.map(v => `${v.x.toFixed(2)},${v.y.toFixed(2)}`).join(" ");
  return (
    <svg data-testid="stat-radar" viewBox={`0 0 ${g.size} ${g.size}`} role="img" aria-label="Build radar" className="mx-auto h-auto w-full max-w-[248px] overflow-visible">
      <defs>
        <radialGradient id="radar-fill" cx="50%" cy="50%" r="65%">
          <stop offset="0%" stopColor="#00cca8" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#00cca8" stopOpacity="0.10" />
        </radialGradient>
      </defs>
      {g.outer.map(o => (
        <line key={`spoke-${o.axis}`} x1={g.cx} y1={g.cy} x2={o.x} y2={o.y} stroke="currentColor" className="text-border" strokeWidth="0.75" opacity="0.5" />
      ))}
      <polygon points={g.ring} fill="none" stroke="currentColor" className="text-border" strokeWidth="1" opacity="0.7" />
      <polygon points={value} fill="url(#radar-fill)" className="stroke-accent" strokeWidth="1.6" strokeLinejoin="round" style={{ filter: "drop-shadow(0 0 6px rgba(0,204,168,0.45))" }} />
      {g.vertices.map(v => <circle key={`dot-${v.axis}`} cx={v.x} cy={v.y} r="2.1" className="fill-accent" />)}
      {g.outer.map((o, i) => {
        // 1.14 keeps the label text inside the viewport even for the widest
        // word (AGENCY) — 1.22 clipped it against the svg edge in the client.
        const lx = g.cx + (o.x - g.cx) * 1.14;
        const ly = g.cy + (o.y - g.cy) * 1.14;
        const anchor = o.x > g.cx + 5 ? "start" : o.x < g.cx - 5 ? "end" : "middle";
        return (
          <text key={`lab-${o.axis}`} data-testid={`radar-label-${o.axis}`} x={lx} y={ly + 2} textAnchor={anchor}
            fontSize="6.5" letterSpacing="0.08em" fill="currentColor" className="text-muted">
            {g.vertices[i]?.label ?? o.axis}
          </text>
        );
      })}
    </svg>
  );
}

interface LoadoutViewProps {
  /** An agent build to edit. Without one this is the standalone, unsaved grid. */
  build?: AgentBuild;
  /** Called with the whole updated build on every equip, rename or intent edit. */
  onBuildChange?: (build: AgentBuild) => void;
  onBack?: () => void;
}

export function LoadoutView({ build, onBuildChange, onBack }: LoadoutViewProps = {}) {
  const { catalog: shipped, error } = useMemo(() => loadCatalog(), []);
  const { env } = useAcquired();
  // The models Memex's engines serve are listed first in the model planes; a saved local model is always kept.
  const savedGear = build ? [build.gear.weapon, ...(Array.isArray(build.gear.belt) ? build.gear.belt : [])].map(g => typeof g === "string" ? g : null) : [];
  const savedKey = savedGear.join("|");
  const catalog = useMemo(() => (shipped ? withLocalModels(shipped, env.engineModels, savedGear) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shipped, env.engineModels, savedKey]);
  // The grid is seeded from the build once per build id; after that the grid owns its
  // state and reports changes upward, so a re-render of the parent cannot reset it.
  const seeded = useMemo(() => (catalog && build ? loadoutFromBuild(catalog, build) : null), [catalog, build?.id]);
  const [state, setState] = useState<LoadoutState | null>(() => seeded?.state ?? (catalog ? emptyLoadout(catalog) : null));
  const latestBuild = useRef(build);
  latestBuild.current = build;
  const seededOnce = useRef(true);
  useEffect(() => {
    if (seededOnce.current) { seededOnce.current = false; return; }
    if (catalog && state && latestBuild.current && onBuildChange) onBuildChange(buildFromLoadout(catalog, latestBuild.current, state));
  }, [state]);
  const [focusSlot, setFocusSlot] = useState<string>(() =>
    catalog ? catalog.slots.find(s => s.id !== "belt")?.id ?? catalog.slots[0]?.id ?? "" : "");
  const [armoryMode, setArmoryMode] = useState<"browse" | "backpack">("browse");
  const [stash, setStash] = useState<string[]>([]);
  const [tip, setTip] = useState<string | null>(null);
  const [hint, setHint] = useState("");
  const [filter, setFilter] = useState("");
  // What this machine already has, so the grid can show it. Null sources read as
  // "unknown" (no badge), never as "not acquired".
  const [hideMissing, setHideMissing] = useState(false);
  // The Apply bar is pinned under the header; its host element lives here so the bar can
  // stay in view while the long columns scroll, and the logic stays in LoadoutApply.
  const [barHost, setBarHost] = useState<HTMLElement | null>(null);
  // The build's record of what it acquired and from where. A ref carries it between
  // renders so two acquisitions in one tick (several skills) cannot overwrite each other.
  const ledgerRef = useRef<Record<string, AcquiredRecord>>(build?.acquired ?? {});
  useEffect(() => { ledgerRef.current = build?.acquired ?? {}; }, [build?.id]);
  const recordAcquired = (itemId: string, record: AcquiredRecord) => {
    if (!latestBuild.current || !onBuildChange) return;
    ledgerRef.current = { ...ledgerRef.current, [itemId]: record };
    onBuildChange({ ...latestBuild.current, acquired: ledgerRef.current, updatedAt: new Date().toISOString() });
  };

  const pools = useMemo(() => (catalog ? maxPools(catalog) : null), [catalog]);
  const totals = useMemo(() => (catalog && state ? computeTotals(catalog, state) : null), [catalog, state]);
  const best = useMemo(
    () => (catalog && pools ? bestPerSlot(catalog, catalog.profiles[0]?.id, pools) : null),
    [catalog, pools],
  );
  const prevTotals = useRef<Totals | null>(null);
  useEffect(() => {
    if (totals) prevTotals.current = totals;
  }, [totals]);

  if (!catalog || !state) {
    return (
      <div className="flex-1 overflow-y-auto p-4">
        <h2 className="text-sm font-semibold tracking-wide text-text">LOADOUT</h2>
        <div className="text-xs text-yellow mt-2">Catalog unavailable: {error ?? "not loaded"}</div>
      </div>
    );
  }

  const profile = catalog.profiles[0];
  const total = Object.keys(state.gear).length + state.belt.length;
  const beltList = catalog.items.belt ?? [];
  const plane = catalog.items[focusSlot] ?? [];
  const q = filter.trim().toLowerCase();
  const envKnown = env.engineModels !== null || env.skillSlugs !== null;
  const avail = (slotId: string, itemId: string): Availability => availabilityOf(catalog, slotId, itemId, env, build?.acquired);
  const matching = q ? plane.filter(i => `${i.name} ${i.maker ?? ""} ${i.id}`.toLowerCase().includes(q)) : plane;
  const shown = hideMissing && envKnown ? matching.filter(i => { const a = avail(focusSlot, i.id); return a !== "not-acquired" && a !== "missing"; }) : matching;
  const equippedList = [
    ...Object.entries(state.gear).filter(([, id]) => id).map(([slotId, id]) => ({ slotId, itemId: id as string })),
    ...state.belt.filter(Boolean).map(id => ({ slotId: "belt", itemId: id as string })),
  ];
  const acquired = summarize(catalog, equippedList, env, build?.acquired);
  const slotName = catalog.slots.find(s => s.id === focusSlot)?.name ?? focusSlot;
  const tipItem: CatalogItem | null = tip ? plane.find(i => i.id === tip) ?? null : null;
  const rows = pools ? statRows(catalog, pools, totals!) : [];
  // ▲/▼ reflect the last equip change; they clear on the next unrelated re-render
  const dirs = totals && pools && prevTotals.current ? scoreDirections(catalog, pools, prevTotals.current, totals) : null;
  const beltBest = new Set(
    focusSlot === "belt" && pools ? beltRecommendations(catalog, state, profile?.id, pools).map(i => i.id) : [],
  );
  // Display composite, labeled as such: mean of the core-axis pool percentages.
  const coreRows = rows.filter(r => r.kind === "core");
  const rating = coreRows.length ? Math.round((coreRows.reduce((s, r) => s + Math.min(1, r.pct), 0) / coreRows.length) * 100) : 0;
  const weaponItem = itemById(catalog, "weapon", state.gear.weapon ?? null);
  // The Pioneer at the centre is the agent's identity, so it stays Memex teal. Rarity
  // (mythic is red, which reads as an error) is shown on the items and in the caption.
  const ringHue = "#00cca8";
  const equippedPct = total ? equippedCount(state) / total : 0;
  // "vs equipped" comparison for the dock: candidate vs the plane's current item.
  const equippedInPlane = focusSlot === "belt" ? null : itemById(catalog, focusSlot, state.gear[focusSlot] ?? null);

  const pick = (itemId: string) => {
    if (focusSlot === "belt") {
      const frame = freeBeltFrame(state);
      if (frame < 0) { setHint("Utility Belt is full — lift a frame first."); return; }
      setState(equipBelt(state, frame, itemId));
    } else {
      setState(equip(state, focusSlot, itemId));
    }
    setHint("");
  };

  const unequip = (slotId: string, frameIndex?: number) => {
    setState(frameIndex === undefined ? equip(state, slotId, null) : equipBelt(state, frameIndex, null));
  };

  const takeOut = (key: string) => {
    const r = equipFromStash(state, stash, catalog, key);
    if (!r) { setHint("Utility Belt is full — lift a frame first."); return; }
    setState(r.state);
    setStash(r.stash);
    setHint("");
  };

  const focusPlane = (planeId: string) => { setFocusSlot(planeId); setArmoryMode("browse"); setTip(null); setHint(""); };

  /**
   * Plain render helper (NOT a component): a socket cell — hex medallion ringed
   * and glowing in the item's rarity, slot glyph, name, ★ best-in-slot, × to
   * lift. Clicking points the armory at that plane. `pos` places it on the doll
   * via INLINE styles — dynamic `col-start-${n}` class strings would be purged.
   */
  const slotCell = (slotId: string, label: string, frameIndex?: number, pos?: { c: number; r: number }) => {
    const itemId = frameIndex === undefined ? state.gear[slotId] ?? null : state.belt[frameIndex] ?? null;
    const item = itemById(catalog, slotId, itemId);
    const icon = catalog.slots.find(s => s.id === slotId)?.icon ?? "";
    const isBest = item !== null && (frameIndex === undefined ? best?.[slotId] === item.id : beltBest.has(item.id));
    const focused = armoryMode === "browse" && (frameIndex === undefined ? focusSlot === slotId : focusSlot === "belt");
    const cellKey = frameIndex === undefined ? slotId : `${slotId}${frameIndex}`;
    const hue = item ? (RARITY_GLOW[item.rarity] ?? RARITY_GLOW.common) : "#26262b";
    const av: Availability = item ? avail(slotId, item.id) : "unknown";
    return (
      <div
        key={cellKey}
        data-testid={`slot-${cellKey}`}
        role="button"
        tabIndex={0}
        aria-label={label}
        onClick={() => focusPlane(slotId)}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); focusPlane(slotId); } }}
        style={pos ? { gridColumn: pos.c, gridRow: pos.r } : undefined}
        className={`group relative flex cursor-pointer select-none flex-col items-center gap-1 rounded-lg px-1 py-1.5 text-center transition-all outline-none
          focus-visible:ring-1 focus-visible:ring-accent ${focused ? "bg-accent/5" : "hover:bg-surface2/60"} ${av === "not-acquired" ? "opacity-60 saturate-50" : av === "missing" ? "ring-1 ring-yellow/50" : ""}`}
      >
        {item && (
          <button
            data-testid={`unequip-${cellKey}`}
            aria-label={`Unequip ${label}`}
            onClick={e => { e.stopPropagation(); unequip(slotId, frameIndex); }}
            className="absolute right-0 top-0 z-10 rounded px-1 text-[11px] leading-none text-faint hover:text-red"
          >
            ×
          </button>
        )}
        <div
          className="relative flex h-[50px] w-[50px] shrink-0 items-center justify-center transition-all"
          style={item ? { filter: `drop-shadow(0 0 5px ${hue}38)` } : undefined}
        >
          <div className="absolute inset-0" style={{ clipPath: HEX, background: item ? hue : "#26262b" }} aria-hidden="true" />
          <div
            data-testid={`tile-${cellKey}`}
            className={`absolute inset-[2px] flex items-center justify-center bg-canvas font-mono text-[11px] ${item ? `border-2 ${rarityClass(item.rarity)}` : "border-2 border-dashed border-border text-faint"}`}
            style={{ clipPath: HEX }}
          >
            {item ? monogram(item) : "—"}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <span data-testid={`glyph-${cellKey}`} className={item ? rarityClass(item.rarity).split(" ")[1] : "text-faint"}>
            <SlotIcon icon={icon} />
          </span>
          <span className={`text-[9px] uppercase tracking-wider ${focused ? "text-accent" : "text-muted"}`}>{label}</span>
          {isBest && <span data-testid={`slot-bis-${cellKey}`} className="text-[9px] leading-none text-accent" title="Best in slot for this profile">★</span>}
        </div>
        <div className={`w-full truncate text-[10px] ${item ? rarityClass(item.rarity).split(" ")[1] : "text-faint"}`} title={item ? `${item.name} · ${catalog.rarityLabels[item.rarity] ?? item.rarity}` : undefined}>
          {item ? item.name : "empty"}
        </div>
        {av === "not-acquired" && <div data-testid={`avail-${cellKey}`} className="text-[8px] uppercase tracking-wider text-faint">○ not acquired</div>}
        {av === "missing" && <div data-testid={`avail-${cellKey}`} className="text-[8px] uppercase tracking-wider text-yellow">⚠ missing</div>}
      </div>
    );
  };

  const renderCmp = (it: CatalogItem) => {
    if (!equippedInPlane || equippedInPlane.id === it.id) return null;
    const deltas: { k: string; d: number }[] = [];
    for (const k of Object.keys({ ...equippedInPlane.stats, ...it.stats })) {
      const d = (it.stats[k] ?? 0) - (equippedInPlane.stats[k] ?? 0);
      if (d !== 0) deltas.push({ k, d });
    }
    for (const k of Object.keys({ ...equippedInPlane.sec, ...it.sec })) {
      const d = (it.sec?.[k] ?? 0) - (equippedInPlane.sec?.[k] ?? 0);
      if (d !== 0) deltas.push({ k, d });
    }
    if (!deltas.length) return null;
    return (
      <div data-testid={`cmp-${it.id}`} className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="text-[9px] uppercase tracking-wider text-faint">vs {equippedInPlane.name}</span>
        {deltas.slice(0, 7).map(({ k, d }) => (
          <span key={k} className={`font-mono text-[9px] ${d > 0 ? "text-green" : "text-red"}`}>
            {statKeyLabel(catalog, k)} {d > 0 ? "▲" : "▼"}{Math.abs(d)}
          </span>
        ))}
      </div>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-3 lg:p-4 max-w-[1400px] mx-auto w-full">
      <div data-testid="persona-crest" className="flex items-center gap-3 rounded-lg border border-accent/25 bg-gradient-to-r from-surface2 to-surface px-3 py-2.5">
        <div
          className="flex h-11 w-11 shrink-0 items-center justify-center bg-canvas font-mono text-sm text-accent"
          style={{ clipPath: HEX, boxShadow: "0 0 14px rgba(0,204,168,0.28)" }}
          aria-hidden="true"
        >
          <PioneerEmblem seat={seatOf(build?.seat).key} size={22} />
        </div>
        <div className="min-w-0 flex-1">
          {build ? (
            <>
              <div className="flex items-center gap-2">
                {onBack && <button onClick={onBack} className="text-[10px] uppercase tracking-widest text-faint hover:text-text">← Agents</button>}
              </div>
              <input
                aria-label="Agent name"
                value={build.name}
                onChange={(e) => onBuildChange?.({ ...build, name: e.target.value, updatedAt: new Date().toISOString() })}
                className="w-full bg-transparent text-sm font-semibold tracking-wide text-text focus:outline-none focus:ring-1 focus:ring-accent/60 rounded"
              />
              <input
                aria-label="Agent intent"
                value={build.intent}
                placeholder="What is this agent for?"
                onChange={(e) => onBuildChange?.({ ...build, intent: e.target.value, updatedAt: new Date().toISOString() })}
                className="w-full bg-transparent text-[10px] text-muted placeholder:text-faint focus:outline-none focus:ring-1 focus:ring-accent/60 rounded"
              />
            </>
          ) : (
            <>
              <div className="text-[9px] uppercase tracking-widest text-faint"><Jargon term="loadout">Loadout</Jargon></div>
              <div className="text-sm font-semibold tracking-wide text-text">{profile?.name ?? "Build"}</div>
              {profile?.purpose && <div className="truncate text-[10px] text-muted">{profile.purpose}</div>}
            </>
          )}
        </div>
        <span className="font-mono text-[10px] text-muted">equipped {equippedCount(state)}/{total}</span>
        {envKnown && (acquired.ready + acquired.toAcquire + acquired.missing > 0) && (
          <span data-testid="acquired-summary" className="font-mono text-[10px] text-muted" title="Models and skills in this build: already on this machine vs fetched on first apply. Tools and plugins are installed manually.">
            <span className="text-accent">● {acquired.ready} ready</span>
            {acquired.toAcquire > 0 && <span className="text-faint"> · ○ {acquired.toAcquire} to acquire</span>}
            {acquired.missing > 0 && <span className="text-yellow"> · ⚠ {acquired.missing} missing</span>}
          </span>
        )}
        <div className="text-right" title="Display composite: mean of the core-axis percentages of the best build this catalog allows — ours, not an upstream number.">
          <div className="text-[8px] uppercase tracking-widest text-faint">Build rating</div>
          <div data-testid="build-rating" className="font-mono text-xl leading-none text-accent" style={{ textShadow: "0 0 12px rgba(0,204,168,0.45)" }}>{rating}</div>
        </div>
      </div>
      <div ref={setBarHost} data-testid="apply-bar-host" className="sticky top-0 z-20 mt-2" />
      {hint && <div className="mt-2 text-[10px] text-yellow">{hint}</div>}
      {seeded && seeded.missing.length > 0 && (
        <div role="status" className="mt-2 text-[10px] text-yellow">
          {seeded.missing.length} saved item{seeded.missing.length === 1 ? " is" : "s are"} no longer in the catalog and left empty: {seeded.missing.join(", ")}
        </div>
      )}

      <div className="mt-3 space-y-3 lg:grid lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)_minmax(0,360px)] lg:items-stretch lg:gap-3 lg:space-y-0">
        {/* DOLL STAGE — center zone (DOM-first: the primary read on narrow screens) */}
        <div className="lg:col-start-2 lg:row-start-1">
          <div
            data-testid="doll-stage"
            className="relative rounded-xl border border-border/60 bg-surface px-2 py-3 shadow-[inset_0_0_60px_rgba(0,0,0,0.55)]"
            style={{ backgroundImage: `radial-gradient(ellipse at 50% 42%, ${ringHue}14, transparent 62%)` }}
          >
            <div className="grid grid-cols-3 gap-x-1 gap-y-1.5">
              {catalog.slots.filter(s => s.id !== "belt").map(s =>
                slotCell(s.id, s.name, undefined, DOLL_POS[s.id] ?? { c: 2, r: 4 }))}
              {/* Abstract reactive avatar: monogram hex + equipped progress ring,
                  hue and inner frame follow the Core Model's rarity. */}
              <div className="relative col-start-2 row-start-2 row-span-2 flex items-center justify-center">
                <svg viewBox="0 0 200 200" className="h-[186px] w-[186px] max-w-full" role="img" data-testid="avatar-ring"
                  aria-label={`Equipped ${equippedCount(state)} of ${total} slots`}>
                  <g className="text-faint" opacity="0.4">
                    {Array.from({ length: 36 }).map((_, i) => {
                      const a = (i / 36) * Math.PI * 2;
                      return <line key={i} x1={100 + Math.cos(a) * 88} y1={100 + Math.sin(a) * 88} x2={100 + Math.cos(a) * 93} y2={100 + Math.sin(a) * 93} stroke="currentColor" strokeWidth={i % 3 === 0 ? 2 : 1} />;
                    })}
                  </g>
                  <circle cx="100" cy="100" r="80" fill="none" stroke="currentColor" className="text-border" strokeWidth="3" opacity="0.5" />
                  <circle
                    cx="100" cy="100" r="80" fill="none" stroke={ringHue} strokeWidth="3" strokeLinecap="round"
                    strokeDasharray={`${(equippedPct * 2 * Math.PI * 80).toFixed(2)} ${(2 * Math.PI * 80).toFixed(2)}`}
                    transform="rotate(-90 100 100)"
                    style={{ transition: "stroke-dasharray 500ms ease, stroke 500ms ease", filter: `drop-shadow(0 0 5px ${ringHue}88)` }}
                  />
                  <polygon points="100,42 150,71 150,129 100,158 50,129 50,71" fill="none" stroke={ringHue} strokeWidth="1" opacity={weaponItem ? 0.7 : 0.25} style={{ transition: "stroke 500ms ease" }} />
                </svg>
                <div
                  className="absolute flex h-[62px] w-[62px] items-center justify-center bg-canvas font-mono text-lg"
                  style={{ clipPath: HEX, border: `2px solid ${ringHue}`, color: ringHue, filter: `drop-shadow(0 0 8px ${ringHue}55)` }}
                  aria-hidden="true"
                >
                  <PioneerEmblem seat={seatOf(build?.seat).key} size={30} />
                </div>
                <div className="absolute bottom-1 text-center leading-tight">
                  <div data-testid="avatar-persona" className="text-[9px] uppercase tracking-widest text-muted">
                    {seatOf(build?.seat).label}{seatOf(build?.seat).persona ? ` · ${seatOf(build?.seat).persona}` : ""}
                  </div>
                  <div className="text-[8px] uppercase tracking-widest text-faint">
                    {weaponItem ? `${catalog.rarityLabels[weaponItem.rarity] ?? weaponItem.rarity} core` : "no core model"}
                  </div>
                </div>
              </div>
            </div>
            <div className="mt-2 border-t border-border/60 pt-2">
              <div className="mb-1 text-center text-[8px] uppercase tracking-widest text-faint">
                utility belt · {beltList.length} options · picks fill the first free frame
              </div>
              <div className="grid grid-cols-3 gap-x-1">
                {state.belt.map((_, i) => slotCell("belt", `Utility Belt ${i + 1}`, i))}
              </div>
            </div>
          </div>
        </div>

        {/* ARMORY — left zone */}
        <div className="lg:col-start-1 lg:row-start-1">
          <div className={`${card} lg:h-full lg:flex lg:flex-col lg:gap-2`}>
            <div className="text-xs font-semibold tracking-wide text-text">
              ARMORY <span className="text-muted font-normal">— {armoryMode === "backpack" ? `${stash.length} parked` : `${slotName} · ${q ? `${shown.length} of ${plane.length}` : plane.length} items`}</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {catalog.slots.map(s => (
                <button
                  key={s.id}
                  data-testid={`chip-${s.id}`}
                  aria-pressed={armoryMode === "browse" && s.id === focusSlot}
                  onClick={() => focusPlane(s.id)}
                  style={{ clipPath: CHAMFER }}
                  className={`flex items-center gap-1 border px-1.5 py-1 text-[9px] uppercase tracking-wider transition-colors ${
                    armoryMode === "browse" && s.id === focusSlot ? "border-accent bg-accent/10 text-accent" : "border-border/60 text-muted hover:text-text"}`}
                >
                  <span className={s.id === focusSlot && armoryMode === "browse" ? "text-accent" : "text-faint"}>
                    <SlotIcon icon={s.icon ?? ""} size={10} />
                  </span>
                  {s.name} <span className="text-faint">{(catalog.items[s.id] ?? []).length}</span>
                </button>
              ))}
              <button
                data-testid="chip-backpack"
                aria-pressed={armoryMode === "backpack"}
                onClick={() => { setArmoryMode("backpack"); setTip(null); }}
                style={{ clipPath: CHAMFER }}
                className={`border px-1.5 py-1 text-[9px] uppercase tracking-wider transition-colors ${
                  armoryMode === "backpack" ? "border-accent2 bg-accent2/10 text-accent2" : "border-accent2/40 text-accent2 hover:text-text"}`}
              >
                backpack <span className="font-mono">{stash.length}</span>
              </button>
            </div>

            <input
              data-testid="armory-filter"
              aria-label="Filter items"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              placeholder="filter by name, maker, or repo…"
              className="rounded border border-border/60 bg-canvas px-2 py-1 text-[10px] text-text placeholder:text-faint focus:border-accent focus:outline-none"
            />
            {envKnown && armoryMode === "browse" && (
              <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-muted" title="Models and skills not yet on this machine are fetched only when an agent that uses them is applied.">
                <input data-testid="hide-missing" type="checkbox" checked={hideMissing} onChange={e => setHideMissing(e.target.checked)} className="accent-accent" />
                Hide items not on this machine
              </label>
            )}

            {armoryMode === "backpack" ? (
              <div className="min-h-[6rem] max-h-[320px] overflow-y-auto pr-1 lg:max-h-none lg:flex-1">
                {stash.length === 0 ? (
                  <div className="text-[10px] text-faint">Nothing parked — press hold on any item to drop it in the backpack.</div>
                ) : (
                  <div className="space-y-1.5">
                    {stash.map(key => {
                      const f = stashItem(catalog, key);
                      if (!f) return null;
                      const planeName = catalog.slots.find(s => s.id === f.slotId)?.name ?? f.slotId;
                      return (
                        <div key={key} data-testid={`stash-${key}`} className={`flex items-center gap-2 rounded border bg-surface px-2 py-1 ${rarityClass(f.item.rarity)}`} style={{ boxShadow: glow(f.item.rarity, 0.6) }}>
                          <span className="font-mono text-[10px]">{monogram(f.item)}</span>
                          <span className="min-w-0 flex-1 truncate text-xs text-text">{f.item.name}</span>
                          <span className="text-[10px] text-faint">{planeName}</span>
                          <button data-testid={`stash-equip-${key}`} onClick={() => takeOut(key)} className="text-[10px] text-accent">equip</button>
                          <button data-testid={`stash-drop-${key}`} onClick={() => setStash(toggleStash(stash, key))} aria-label={`Drop ${f.item.name}`} className="text-[10px] text-faint hover:text-red">×</button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="grid max-h-[320px] auto-rows-min grid-cols-2 gap-1.5 overflow-y-auto pr-1 lg:max-h-none lg:flex-1">
                {shown.map(it => {
                  const key = stashKey(focusSlot, it.id);
                  const held = stash.includes(key);
                  const isBest = focusSlot === "belt" ? beltBest.has(it.id) : best?.[focusSlot] === it.id;
                  const isEquipped = focusSlot === "belt" ? state.belt.includes(it.id) : state.gear[focusSlot] === it.id;
                  return (
                    <div
                      key={it.id}
                      data-testid={`browse-${it.id}`}
                      className={`relative rounded-lg border border-opacity-40 bg-surface/70 px-2 py-1.5 transition-all hover:border-opacity-90 hover:bg-surface2 ${rarityClass(it.rarity)} ${avail(focusSlot, it.id) === "not-acquired" ? "border-dashed opacity-60 saturate-50 hover:opacity-100 hover:saturate-100" : avail(focusSlot, it.id) === "missing" ? "ring-1 ring-yellow/40" : ""}`}
                      style={tip === it.id ? { boxShadow: glow(it.rarity, 1.2) } : undefined}
                      onMouseEnter={() => setTip(it.id)}
                      onMouseLeave={() => setTip(null)}
                      onFocus={() => setTip(it.id)}
                      onBlur={() => setTip(null)}
                    >
                      <button data-testid={`pick-${it.id}`} onClick={() => pick(it.id)} className="block w-full text-left">
                        <div className="flex items-center gap-1.5">
                          <span className={`flex h-6 w-6 shrink-0 items-center justify-center font-mono text-[9px] ${rarityClass(it.rarity)}`} style={{ clipPath: HEX, background: `${(RARITY_GLOW[it.rarity] ?? RARITY_GLOW.common)}22` }}>{monogram(it)}</span>
                          <span className="min-w-0">
                            <span className="block truncate text-xs text-text">{it.name}</span>
                            <span className={`text-[9px] uppercase tracking-wider ${rarityClass(it.rarity).split(" ")[1]}`}>
                              {catalog.rarityLabels[it.rarity] ?? it.rarity}
                              {typeof it.price === "number" && <span className="ml-1 font-mono text-faint normal-case tracking-normal">p{it.price}</span>}
                            </span>
                            {(() => {
                              const a = avail(focusSlot, it.id);
                              if (a === "unknown") return null;
                              return (
                                <span data-testid={`avail-${it.id}`} data-state={a} className={`block text-[8px] uppercase tracking-wider ${a === "ready" ? "text-accent" : a === "missing" ? "text-yellow" : "text-faint"}`} title={a === "manual" ? "The app cannot tell whether this is installed" : a === "ready" ? "Available on this machine" : a === "missing" ? "Acquired before, but no longer found where it was put — see Apply to Memex" : "Fetched the first time an agent that uses it is applied"}>
                                  {a === "ready" ? "● " : a === "not-acquired" ? "○ " : a === "missing" ? "⚠ " : "◇ "}{AVAILABILITY_LABEL[a]}
                                </span>
                              );
                            })()}
                          </span>
                        </div>
                        {isBest && <span data-testid={`bis-${it.id}`} className="absolute right-1.5 top-1 text-[9px] uppercase text-accent">best</span>}
                        {isEquipped && <span data-testid={`equipped-${it.id}`} className="absolute left-1.5 top-1 rounded-sm bg-accent/15 px-1 text-[8px] uppercase tracking-wider text-accent">on</span>}
                      </button>
                      <button
                        data-testid={`hold-${it.id}`}
                        onClick={() => setStash(toggleStash(stash, key))}
                        className={`mt-1 text-[9px] uppercase tracking-wider ${held ? "text-accent" : "text-faint hover:text-text"}`}
                      >
                        {held ? "held ✓" : "hold"}
                      </button>
                    </div>
                  );
                })}
                {shown.length === 0 && (
                  <div className="col-span-2 text-[10px] text-faint">Nothing in {slotName} matches "{filter.trim()}".</div>
                )}
              </div>
            )}

            <div className="min-h-[5rem] shrink-0 rounded-lg border border-border/60 bg-canvas px-3 py-2">
              {armoryMode === "browse" && tipItem ? (
                <div data-testid={`tip-${tipItem.id}`}>
                  <div className="text-xs">
                    <span className="text-text">{tipItem.name}</span> ·{" "}
                    <span className={rarityClass(tipItem.rarity).split(" ")[1]}>{catalog.rarityLabels[tipItem.rarity] ?? tipItem.rarity}</span>
                    {typeof tipItem.price === "number" && <span className="ml-2 font-mono text-[10px] text-faint">price {tipItem.price}</span>}
                  </div>
                  {tipItem.desc && <div className="mt-0.5 line-clamp-2 text-[10px] text-muted">{tipItem.desc}</div>}
                  {tipItem.use_when.length > 0 && (
                    <ul className="mt-0.5 list-disc pl-4 text-[10px] text-muted">
                      {tipItem.use_when.slice(0, 2).map(u => <li key={u}>{u}</li>)}
                    </ul>
                  )}
                  {renderCmp(tipItem)}
                  <a data-testid="tip-link" href={itemUrl(tipItem)} target="_blank" rel="noreferrer" className="mt-0.5 inline-block text-[10px] text-accent">
                    {tipItem.id}
                  </a>
                </div>
              ) : (
                <div className="text-[10px] text-faint">
                  {armoryMode === "backpack"
                    ? "Equip parks the item into its home plane — the backpack keeps slots apart on purpose."
                    : `Hover to compare against what is equipped — click to equip into ${slotName}.`}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* BUILD / CREW / DEPLOY — right zone */}
        <div className="space-y-3 lg:col-start-3 lg:row-start-1">
          {pools && totals && (
            <div className={card}>
              <div className="text-xs font-semibold tracking-wide text-text mb-1">
                THE BUILD <span className="text-muted font-normal">— share of the best build this catalog allows · COST scores what is left unspent</span>
              </div>
              <RadarDial catalog={catalog} pools={pools} totals={totals} />
              <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5">
                {rows.map(r => (
                  <div key={r.axis} data-testid={`stat-${r.axis}`}>
                    <div className="flex items-baseline justify-between">
                      <span className="text-[9px] uppercase tracking-wider text-muted">{r.label}</span>
                      <span className="font-mono text-[10px] text-text">
                        {Math.round(r.value)}
                        {dirs && dirs[r.axis] === "up" && <span data-testid={`dir-${r.axis}`} className="text-green"> ▲</span>}
                        {dirs && dirs[r.axis] === "down" && <span data-testid={`dir-${r.axis}`} className="text-red"> ▼</span>}
                      </span>
                    </div>
                    <div className="mt-0.5 h-1 overflow-hidden rounded bg-surface">
                      <div
                        className={`h-1 rounded transition-all duration-300 ${r.kind === "core" ? "bg-accent" : "bg-accent2"}`}
                        style={{ width: `${Math.min(100, Math.round(r.pct * 100))}%`, boxShadow: r.kind === "core" ? "0 0 6px rgba(0,204,168,0.4)" : "0 0 6px rgba(149,128,255,0.35)" }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className={card}>
            <div className="text-xs font-semibold tracking-wide text-text mb-1.5">
              THE CREW <span className="text-muted font-normal">— the seven Pioneer seats; this card writes the Everything-else row, never theirs</span>
            </div>
            <div className="grid grid-cols-7 gap-1">
              {PIONEER_SEATS.map(s => {
                const mine = (build?.seat ?? null) === s.key;
                return (
                  <div
                    key={s.key}
                    data-testid={`crew-${s.key}`}
                    aria-current={mine ? "true" : undefined}
                    className={`flex min-w-0 flex-col items-center gap-0.5 rounded-md border px-0.5 py-1.5 transition-colors ${mine ? "border-accent/60 bg-accent/10 text-accent" : "border-border/50 bg-surface text-muted hover:border-accent/30 hover:text-text"}`}
                    title={s.persona ? `${s.label} — ${s.persona}` : s.label}
                  >
                    <PioneerEmblem seat={s.key} size={20} />
                    <span className="max-w-full truncate text-center text-[8px] uppercase leading-tight tracking-wider">{s.label}</span>
                    <span className="max-w-full truncate text-center text-[8px] leading-tight text-faint">{s.persona ?? "Memex"}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <LoadoutApply catalog={catalog} state={state} ledger={build?.acquired} onAcquired={recordAcquired} barHost={barHost} />
        </div>
      </div>

      <div className="mt-3 text-[10px] text-faint">
        Items are real GitHub repositories — catalog from the tracked unfurl planner, dataVersion {catalog.provenance.upstreamDataVersion}.
      </div>
    </div>
  );
}
