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

const ENGINE_NAMES: Record<string, string> = { ollama: "Ollama", "llama.cpp": "llama.cpp", llamacpp: "llama.cpp", lmstudio: "LM Studio", vllm: "vLLM" };
const IP_LIKE = /^(\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-f:]+\]?$/i;

/**
 * The words a person uses for where a model runs: "Local Ollama" for this machine, "Turing Ollama"
 * for another host. A host that is only an IP is named by the lane's own label when it has one
 * (a user who called a lane "Turing"), and by the address otherwise.
 */
/** A host reduced to what identifies it: no scheme, port or brackets, lower case. Used to match an address to a name. */
export function hostKey(host?: string): string {
  if (!host) return "";
  try { return new URL(host.includes("://") ? host : `http://${host}`).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch { return host.toLowerCase(); }
}

/**
 * hostnames maps a host key (see hostKey) to the name the runtime gives that machine ("Turing"). It wins over
 * everything else for a remote host, because a person knows their machines by those names, not by addresses.
 */
export function modelPlace(
  row: { baseUrl?: string; gateway?: string; engineKind?: string; engineLabel?: string },
  hostnames: Record<string, string> = {},
): string {
  if (row.gateway) return row.gateway;
  const engine = ENGINE_NAMES[(row.engineKind ?? "").toLowerCase()] ?? row.engineLabel ?? row.engineKind ?? "engine";
  const where = hostLabel(row.baseUrl);
  if (!where) return engine;
  if (where === "This machine") return `Local ${engine}`;
  const known = hostnames[hostKey(row.baseUrl)];
  if (known) return `${known} ${engine}`;
  if (!IP_LIKE.test(where)) {
    const first = where.split(".")[0];
    return `${first.charAt(0).toUpperCase()}${first.slice(1)} ${engine}`;
  }
  const label = row.engineLabel?.trim();
  if (label && label.toLowerCase() !== engine.toLowerCase()) {
    return label.toLowerCase().includes(engine.toLowerCase()) ? label : `${label} ${engine}`;
  }
  return `${where} ${engine}`;
}

/**
 * The short "where it runs" tag on the composer's model chip: "API" for a provider
 * gateway, "<lane>, this PC" for an engine on this machine, and the host's name for a
 * remote engine (flagged, so a model that leaves this PC is never mistaken for local).
 */
export function modelChipPlace(
  row: { baseUrl?: string; gateway?: string; engineKind?: string; engineLabel?: string } | null | undefined,
  gatewayOwner: string | null = null,
  hostnames: Record<string, string> = {},
): { text: string; remote: boolean } | null {
  if (row?.gateway || (!row && gatewayOwner)) return { text: "API", remote: false };
  if (!row) return null;
  const where = hostLabel(row.baseUrl);
  const lane = row.engineLabel?.trim() ?? "";
  if (!where) return lane ? { text: lane, remote: false } : null;
  if (where === "This machine") return { text: lane ? `${lane}, this PC` : "this PC", remote: false };
  const host = hostnames[hostKey(row.baseUrl)] ?? where;
  return { text: lane && lane.toLowerCase() !== host.toLowerCase() ? `${lane}, ${host}` : host, remote: true };
}

/** Local first, then other machines alphabetically, then providers, then unknown. */
export function compareLocations(a: ModelLocation, b: ModelLocation): number {
  const rank = (l: ModelLocation) => (l.kind === "local" ? 0 : l.key === "unknown" ? 3 : l.kind === "remote" ? 1 : 2);
  return rank(a) - rank(b) || a.label.localeCompare(b.label);
}
