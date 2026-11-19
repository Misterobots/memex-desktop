import type { MeterStyle } from "../../lib/provider-meter";

/** Dollar thresholds for prepaid balances. A top-up can be any size, so a share of the
 * last top-up says little; how close the balance is to zero is what matters. */
export const LOW_USD = 10;
export const EMPTY_USD = 2;

/** Colour by what is left: dollars when the balance is known, else the share remaining. */
function tone(left: number, remainingUsd?: number | null): string {
  if (typeof remainingUsd === "number") return remainingUsd < EMPTY_USD ? "#ef4444" : remainingUsd < LOW_USD ? "#f59e0b" : "#22c55e";
  return left < 0.1 ? "#ef4444" : left < 0.3 ? "#f59e0b" : "#22c55e";
}

/**
 * A usage meter. `fraction` is the share used (0–1), drawn as what remains; null means the provider reports no
 * cap to measure against, which is drawn as an empty, dashed track rather than a guess.
 */
export function UsageMeter({ fraction, remainingUsd, style, size = 16, className = "" }: {
  fraction: number | null;
  /** Dollars left, when known; sets the colour. */
  remainingUsd?: number | null;
  style: MeterStyle;
  size?: number;
  className?: string;
}) {
  const known = fraction !== null;
  // Drawn as a fuel gauge: the fill is what remains, so full means plenty left.
  const f = known ? 1 - (fraction as number) : 0;
  if (style === "percent") {
    return (
      <span className={`font-mono text-[10px] tabular-nums ${known ? "text-muted" : "text-faint"} ${className}`}>
        {known ? `${Math.round(f * 100)}%` : "—"}
      </span>
    );
  }
  if (style === "bar") {
    return (
      <span className={`inline-block h-1.5 rounded-full bg-border/50 overflow-hidden ${known ? "" : "opacity-50"} ${className}`} style={{ width: size * 2 }}>
        <span className="block h-full rounded-full" style={{ width: `${f * 100}%`, background: tone(f, remainingUsd) }} />
      </span>
    );
  }
  const r = (size - 3) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className={className} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={2}
        strokeDasharray={known ? undefined : "2 2"} />
      {known && (
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={tone(f, remainingUsd)} strokeWidth={2} strokeLinecap="round"
          strokeDasharray={`${c * f} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      )}
    </svg>
  );
}

/** A labelled full-width bar, for hover cards. */
export function UsageBar({ fraction, remainingUsd }: { fraction: number | null; remainingUsd?: number | null }) {
  const f = fraction === null ? 0 : 1 - fraction;
  return (
    <div className="h-1.5 w-full rounded-full bg-border/50 overflow-hidden">
      {fraction !== null && f > 0 && <div className="h-full rounded-full" style={{ width: `${Math.max(2, f * 100)}%`, background: tone(f, remainingUsd) }} />}
    </div>
  );
}
