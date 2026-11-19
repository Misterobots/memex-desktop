import { useEffect, useState } from "react";
import { desktop, type VaultEntry, type VaultUsage } from "./desktop";

/** How the usage meter is drawn. A per-viewer preference, kept in localStorage. */
export type MeterStyle = "ring" | "bar" | "percent";
export const METER_STYLES: { id: MeterStyle; label: string }[] = [
  { id: "ring", label: "Ring" },
  { id: "bar", label: "Bar" },
  { id: "percent", label: "Number" },
];
const STYLE_KEY = "memex.meterStyle";
const STYLE_EVENT = "memex:meter-style";

export function readMeterStyle(): MeterStyle {
  try {
    const v = localStorage.getItem(STYLE_KEY);
    if (v === "ring" || v === "bar" || v === "percent") return v;
  } catch { /* storage blocked: use the default */ }
  return "ring";
}

export function writeMeterStyle(style: MeterStyle): void {
  try { localStorage.setItem(STYLE_KEY, style); } catch { /* not persisted; still applied below */ }
  window.dispatchEvent(new CustomEvent(STYLE_EVENT, { detail: style }));
}

export function useMeterStyle(): MeterStyle {
  const [style, setStyle] = useState<MeterStyle>(readMeterStyle);
  useEffect(() => {
    const on = (e: Event) => setStyle((e as CustomEvent<MeterStyle>).detail);
    window.addEventListener(STYLE_EVENT, on);
    return () => window.removeEventListener(STYLE_EVENT, on);
  }, []);
  return style;
}

export type Rates = { inputPerM: number; outputPerM: number };

/** "$0.20 in · $0.80 out per 1M tokens", or the honest absence. */
export function formatRates(rates: Rates | undefined): string {
  if (!rates) return "Rate not published by this provider";
  if (rates.inputPerM === 0 && rates.outputPerM === 0) return "Free";
  const f = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n < 1 ? n.toFixed(3).replace(/0$/, "") : n.toFixed(2)}`;
  return `${f(rates.inputPerM)} in · ${f(rates.outputPerM)} out per 1M tokens`;
}

/** Fraction of the cap used, or null when there is no cap to measure against. */
export function usedFraction(u: VaultUsage | undefined): number | null {
  if (!u || typeof u.used !== "number" || typeof u.limit !== "number" || u.limit <= 0) return null;
  return Math.min(1, Math.max(0, u.used / u.limit));
}

/** Dollars left against the cap, or null when there is no cap. */
export function remainingUsd(u: VaultUsage | undefined): number | null {
  return u && typeof u.used === "number" && typeof u.limit === "number" ? Math.max(0, u.limit - u.used) : null;
}

export function formatUsage(u: VaultUsage | undefined): string {
  if (!u) return "Usage not loaded";
  if (typeof u.used !== "number") return u.detail;
  const money = (n: number) => `$${n.toFixed(2)}`;
  if (typeof u.limit === "number") return `${money(u.limit - u.used)} of ${money(u.limit)} left`;
  return `${money(u.used)} spent`;
}

type Snapshot = { entries: VaultEntry[]; usage: Record<string, VaultUsage> };
let cache: Snapshot = { entries: [], usage: {} };
let inflight: Promise<void> | null = null;
let lastUsage = 0;
const repriced = new Set<string>();
const listeners = new Set<(s: Snapshot) => void>();
const USAGE_EVERY_MS = 60_000;

async function load(force = false): Promise<void> {
  const vault = desktop()?.vault;
  if (!vault) return;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      let entries = await vault.list();
      // Imports made before prices were kept have none; OpenRouter publishes them, so
      // re-read its list once rather than showing "not published" for a priced catalogue.
      const stale = entries.filter((e) => e.id === "openrouter" && e.models.length > 0 && !e.models.some((m) => m.pricing) && !repriced.has(e.id));
      if (stale.length > 0) {
        for (const e of stale) { repriced.add(e.id); await vault.refresh(e.id).catch(() => null); }
        entries = await vault.list();
      }
      let usage = cache.usage;
      if (vault.usage && (force || Date.now() - lastUsage > USAGE_EVERY_MS)) {
        lastUsage = Date.now();
        const rows = await vault.usage().catch(() => [] as VaultUsage[]);
        usage = Object.fromEntries(rows.map((r) => [r.id, r]));
      }
      cache = { entries, usage };
      listeners.forEach((l) => l(cache));
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Imported providers with their published rates, and each provider's reported spend.
 * Shared across every mounted user; spend is re-read at most once a minute. */
export function useProviderMeter(): Snapshot & { refresh: () => void; ratesFor: (provider: string | undefined, model: string) => Rates | undefined } {
  const [snap, setSnap] = useState<Snapshot>(cache);
  useEffect(() => {
    listeners.add(setSnap);
    void load();
    const timer = window.setInterval(() => { void load(); }, USAGE_EVERY_MS);
    const synced = () => { void load(true); };
    window.addEventListener("memex:providers-synced", synced);
    return () => { listeners.delete(setSnap); window.clearInterval(timer); window.removeEventListener("memex:providers-synced", synced); };
  }, []);
  return {
    ...snap,
    refresh: () => { void load(true); },
    ratesFor: (provider, model) => {
      const entry = snap.entries.find((e) => e.id === provider);
      return entry?.models.find((m) => m.id === model)?.pricing;
    },
  };
}
