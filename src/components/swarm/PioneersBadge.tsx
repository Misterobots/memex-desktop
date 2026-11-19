import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MessageEvent } from "../../types/memex";
import { pioneerRunSummary, pioneersFromEvents } from "./PioneersView";
import { composerClearanceForViewport } from "./pioneers-layout";

/** Distance (px) of the badge from the right and bottom edges of the window. */
export interface BadgePosition { right: number; bottom: number }

export const BADGE_EDGE_MARGIN = 8;
export const BADGE_DRAG_THRESHOLD = 4;
export const BADGE_KEY_STEP = 16;
export const BADGE_KEY_STEP_LARGE = 64;
const FALLBACK_SIZE = { width: 160, height: 32 };

export const badgeStorageKey = (workspaceKey: string) => `memex.layout.pioneersBadge:${workspaceKey}`;

export function defaultBadgePosition(clearance: number): BadgePosition {
  return { right: 12, bottom: clearance + 12 };
}

/** Keep the badge fully inside the window and above the composer. */
export function clampBadgePosition(
  pos: BadgePosition,
  viewport: { width: number; height: number },
  size: { width: number; height: number },
  clearance: number,
): BadgePosition {
  const maxRight = Math.max(BADGE_EDGE_MARGIN, viewport.width - size.width - BADGE_EDGE_MARGIN);
  const maxBottom = Math.max(clearance, viewport.height - size.height - BADGE_EDGE_MARGIN);
  return {
    right: Math.round(Math.min(maxRight, Math.max(BADGE_EDGE_MARGIN, pos.right))),
    bottom: Math.round(Math.min(maxBottom, Math.max(clearance, pos.bottom))),
  };
}

function loadPosition(workspaceKey: string): BadgePosition | null {
  try {
    const raw = localStorage.getItem(badgeStorageKey(workspaceKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BadgePosition>;
    if (Number.isFinite(parsed.right) && Number.isFinite(parsed.bottom)) return { right: Number(parsed.right), bottom: Number(parsed.bottom) };
  } catch { /* storage unavailable or corrupt */ }
  return null;
}

function savePosition(workspaceKey: string, pos: BadgePosition | null) {
  try {
    if (pos) localStorage.setItem(badgeStorageKey(workspaceKey), JSON.stringify(pos));
    else localStorage.removeItem(badgeStorageKey(workspaceKey));
  } catch { /* storage unavailable */ }
}

/**
 * Collapsed Pioneers indicator. It derives its counts from the same
 * pioneersFromEvents roster as the open panel, so it stays live while collapsed,
 * and can be dragged (or moved with arrow keys) out of the way.
 */
export function PioneersBadge({ events, active, workspaceKey = "global", onOpen }: {
  events: MessageEvent[];
  active: boolean;
  workspaceKey?: string;
  onOpen: () => void;
}) {
  const workers = useMemo(() => pioneersFromEvents(events), [events]);
  const summary = useMemo(() => pioneerRunSummary(events, active), [events, active]);
  const counts = useMemo(() => ({
    running: workers.filter((w) => w.state === "running").length,
    done: workers.filter((w) => w.state === "completed").length,
    failed: workers.filter((w) => w.state === "failed").length,
  }), [workers]);

  const ref = useRef<HTMLButtonElement>(null);
  const [saved, setSaved] = useState<BadgePosition | null>(() => loadPosition(workspaceKey));
  const [clearance, setClearance] = useState(() => composerClearanceForViewport(window.innerHeight, undefined));
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const [drag, setDrag] = useState<BadgePosition | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => { setSaved(loadPosition(workspaceKey)); }, [workspaceKey]);

  useEffect(() => {
    const update = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      const composer = document.querySelector<HTMLElement>(".memex-composer");
      setClearance(composerClearanceForViewport(window.innerHeight, composer?.getBoundingClientRect().top));
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("memex:layout-change", update);
    return () => { window.removeEventListener("resize", update); window.removeEventListener("memex:layout-change", update); };
  }, []);

  const sizeNow = useCallback(() => {
    const el = ref.current;
    return { width: el?.offsetWidth || FALLBACK_SIZE.width, height: el?.offsetHeight || FALLBACK_SIZE.height };
  }, []);
  const clamp = useCallback((pos: BadgePosition) => clampBadgePosition(pos, { width: window.innerWidth, height: window.innerHeight }, sizeNow(), clearance), [clearance, sizeNow]);

  const base = defaultBadgePosition(clearance);
  const position = clampBadgePosition(drag ?? saved ?? base, viewport, sizeNow(), clearance);

  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== undefined && event.button > 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = position;
    let moved = false;
    let latest = origin;
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < BADGE_DRAG_THRESHOLD) return;
      moved = true;
      latest = clamp({ right: origin.right - dx, bottom: origin.bottom - dy });
      setDrag(latest);
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (moved) {
        suppressClick.current = true;
        // The click (if any) fires right after pointerup; clear the flag afterwards.
        setTimeout(() => { suppressClick.current = false; }, 0);
        setSaved(latest);
        setDrag(null);
        savePosition(workspaceKey, latest);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const reset = () => { setSaved(null); setDrag(null); savePosition(workspaceKey, null); };

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? BADGE_KEY_STEP_LARGE : BADGE_KEY_STEP;
    // Arrow direction is the direction the badge moves on screen; [dx, dy] in screen px.
    const delta: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (event.key === "Home" || event.key === "Escape") { event.preventDefault(); reset(); return; }
    const d = delta[event.key];
    if (!d) return;
    event.preventDefault();
    const next = clamp({ right: position.right - d[0], bottom: position.bottom - d[1] });
    setSaved(next);
    savePosition(workspaceKey, next);
  };

  if (!workers.length && !active) return null;

  const live = counts.running > 0 || active;
  return (
    <button
      ref={ref}
      type="button"
      data-testid="pioneers-badge"
      aria-label={`Pioneers: ${summary}. Press Enter to open, arrow keys to move, Home to reset position.`}
      title="Drag to move · arrow keys to nudge · double-click or Home to reset"
      onClick={() => { if (suppressClick.current) return; onOpen(); }}
      onDoubleClick={reset}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      style={{ right: position.right, bottom: position.bottom, touchAction: "none" }}
      className={`fixed z-30 flex select-none items-center gap-2 rounded-full border border-accent/40 bg-surface/95 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-accent shadow-xl backdrop-blur transition-colors hover:bg-accent/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${drag ? "cursor-grabbing" : "cursor-grab"}`}
    >
      <span data-testid="pioneers-badge-dot" className={`h-2 w-2 rounded-full ${live ? "bg-accent animate-pulse" : "bg-emerald-400"}`} />
      <span>{summary}</span>
      {counts.done > 0 && <span className="normal-case tracking-normal text-emerald-400">{counts.done} done</span>}
      {counts.failed > 0 && <span className="normal-case tracking-normal text-red-400">{counts.failed} failed</span>}
    </button>
  );
}
