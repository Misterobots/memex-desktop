/** Where a model physically lives, in words the picker can group by. */
export interface ModelLocation {
  /** Stable grouping key. */
  key: string;
  /** "This machine", a hostname, or "Provider · <name>". */
  label: string;
  kind: "local" | "remote" | "provider";
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);

export function hostLabel(host?: string): string {
  if (!host) return "";
  let name = host;
  try { name = new URL(host.includes("://") ? host : `http://${host}`).hostname; } catch { /* keep the raw value */ }
  // Loopback is this machine whatever the box is called; any other host shows as itself.
  return LOOPBACK.has(name) ? "This machine" : name;
}

export function modelLocation(row: { baseUrl?: string; gateway?: string }): ModelLocation {
  if (row.gateway) return { key: `provider:${row.gateway}`, label: `Provider · ${row.gateway}`, kind: "provider" };
  const label = hostLabel(row.baseUrl);
  if (!label) return { key: "unknown", label: "Unknown location", kind: "remote" };
  return { key: `host:${label}`, label, kind: label === "This machine" ? "local" : "remote" };
}

/** Local first, then other machines alphabetically, then providers, then unknown. */
export function compareLocations(a: ModelLocation, b: ModelLocation): number {
  const rank = (l: ModelLocation) => (l.kind === "local" ? 0 : l.key === "unknown" ? 3 : l.kind === "remote" ? 1 : 2);
  return rank(a) - rank(b) || a.label.localeCompare(b.label);
}
