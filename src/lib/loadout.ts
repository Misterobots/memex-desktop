/**
 * Loadout builder state (MEMEX_LOADOUT_PLAN.md B1 + B2) — pure transitions only.
 *
 * The grid view reads/writes nothing; every equip/unequip is a pure function
 * returning a fresh state, so the reducer is testable without a DOM and the
 * view can never mutate history. Belt is 3 free frames; gear slots hold one.
 * Stash entries are plane-qualified — see stashKey for why.
 */
import type { Catalog, CatalogItem } from "./catalog";

export interface LoadoutState {
  /** slotId -> item id (catalog items are keyed by their slot list) */
  gear: Record<string, string | null>;
  /** the Utility Belt's three frames, any-slot semantics live in the catalog's belt list */
  belt: (string | null)[];
  BELT_FRAMES: 3;
}

export function emptyLoadout(catalog: Catalog): LoadoutState {
  const gear: Record<string, string | null> = {};
  for (const s of catalog.slots) if (s.id !== "belt") gear[s.id] = null;
  return { gear, belt: [null, null, null], BELT_FRAMES: 3 };
}

export function itemById(catalog: Catalog, slotId: string, itemId: string | null): CatalogItem | null {
  if (!itemId) return null;
  return (catalog.items[slotId] ?? []).find(i => i.id === itemId) ?? null;
}

export function equip(state: LoadoutState, slotId: string, itemId: string | null): LoadoutState {
  if (slotId === "belt") return state; // belt goes through equipBelt — a silent wrong-path write is worse than a no-op
  if (!(slotId in state.gear)) return state;
  return { ...state, gear: { ...state.gear, [slotId]: itemId } };
}

export function equipBelt(state: LoadoutState, frame: number, itemId: string | null): LoadoutState {
  if (frame < 0 || frame >= state.belt.length) return state;
  const belt = state.belt.slice();
  belt[frame] = itemId;
  return { ...state, belt };
}

export function equippedCount(state: LoadoutState): number {
  return Object.values(state.gear).filter(Boolean).length + state.belt.filter(Boolean).length;
}

/**
 * Stash entries are PLANE-QUALIFIED `slotId:itemId`. Catalog ids repeat across
 * planes (the same repo can sit in both weapon and belt), so a bare id has no
 * single home slot — an unqualified stash would equip into the wrong plane.
 * GitHub repo names cannot contain ":", so the key parses on the first colon.
 */
export function stashKey(slotId: string, itemId: string): string {
  return `${slotId}:${itemId}`;
}

export function parseStashKey(key: string): { slotId: string; itemId: string } {
  const i = key.indexOf(":");
  return i < 0 ? { slotId: "", itemId: key } : { slotId: key.slice(0, i), itemId: key.slice(i + 1) };
}

/** Resolve a stash key against its own plane only — never across planes. */
export function stashItem(catalog: Catalog, key: string): { slotId: string; item: CatalogItem } | null {
  const { slotId, itemId } = parseStashKey(key);
  const item = itemById(catalog, slotId, itemId);
  return item ? { slotId, item } : null;
}

/** Hold/drop toggle — returns a fresh array; never touches the input. */
export function toggleStash(stash: string[], key: string): string[] {
  return stash.includes(key) ? stash.filter(s => s !== key) : [...stash, key];
}

/** First free belt frame, or -1 when the belt is full. */
export function freeBeltFrame(state: LoadoutState): number {
  return state.belt.findIndex(b => b === null);
}

/**
 * Take a stashed item out: equip it into the plane it was held FROM (belt ->
 * first free frame) and consume the stash entry. Returns null when there is
 * no room or no such item — an honest refusal, never a silent replace.
 */
export function equipFromStash(
  state: LoadoutState,
  stash: string[],
  catalog: Catalog,
  key: string,
): { state: LoadoutState; stash: string[] } | null {
  const found = stashItem(catalog, key);
  if (!found) return null;
  const nextStash = stash.filter(s => s !== key);
  if (found.slotId === "belt") {
    const frame = freeBeltFrame(state);
    if (frame < 0) return null;
    return { state: equipBelt(state, frame, found.item.id), stash: nextStash };
  }
  if (!(found.slotId in state.gear)) return null;
  return { state: equip(state, found.slotId, found.item.id), stash: nextStash };
}

/** Monogram for a tile: the catalog's `mono:XY` icon when present, else initials of the name. */
export function monogram(it: CatalogItem): string {
  if (it.icon && it.icon.startsWith("mono:")) return it.icon.slice(5).slice(0, 2).toUpperCase();
  return (it.name || it.id).split(/[\s/_-]+/).map(w => w[0]).join("").slice(0, 2).toUpperCase();
}

/**
 * Rarity -> Memex signal colors (theme decision B1/B5: signal classes, not gemstones).
 * common=faint, magic=purple, rare=emerald, legendary=amber, unique=teal, mythic=red.
 */
export const RARITY_CLASS: Record<string, string> = {
  common: "border-faint text-faint",
  magic: "border-accent2 text-accent2",
  rare: "border-green text-green",
  legendary: "border-yellow text-yellow",
  unique: "border-accent text-accent",
  mythic: "border-red text-red",
};

export function rarityClass(rarity: string): string {
  return RARITY_CLASS[rarity] ?? RARITY_CLASS.common;
}
