/**
 * Memex's Ollama runs on THIS machine. Another machine's Ollama (a LAN node such as
 * a home-lab server) is used only when someone explicitly set an engine up for it
 * with `allowRemote: true`. An address that merely appears in a profile, a default
 * or an inherited setting never sends Memex's models to another machine.
 *
 * The runtime enforces the same rule (agents/ollama_policy.py) from the two
 * variables built here, so a missed path on either side still cannot reach a
 * remote Ollama. Pure (no Node APIs): the renderer imports it through routing-config;
 * this machine's addresses come from local-addresses.ts in the main process.
 */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0", "host.docker.internal", "host.containers.internal"]);

function hostOf(url: string | undefined): string | null {
  try {
    const host = new URL((url ?? "").trim()).hostname.toLowerCase();
    return host.replace(/^\[|\]$/g, "") || null;
  } catch { return null; }
}

/** True when `url` addresses this machine (loopback, a container's host alias, or one of its own IPs). */
export function isLocalOllamaUrl(url: string | undefined, local: string[] = []): boolean {
  const host = hostOf(url);
  if (!host) return false;
  if (LOOPBACK.has(host) || host.startsWith("127.")) return true;
  return local.map((a) => a.toLowerCase()).includes(host);
}

/** The origin of `url` (scheme://host:port), or "" when it is not a URL. */
export function ollamaOrigin(url: string | undefined): string {
  try { return new URL((url ?? "").trim()).origin; } catch { return ""; }
}

/** Origins of engines someone explicitly allowed to be remote. */
export function allowedRemoteOllama(engines: Record<string, { kind?: string; baseUrl?: string; runtimeBaseUrl?: string; allowRemote?: boolean }> | undefined): string[] {
  const out = new Set<string>();
  for (const engine of Object.values(engines ?? {})) {
    if (engine?.kind !== "ollama" || engine.allowRemote !== true) continue;
    for (const url of [engine.baseUrl, engine.runtimeBaseUrl]) { const o = ollamaOrigin(url); if (o) out.add(o); }
  }
  return [...out];
}

/** Whether Memex may send Ollama work to `url`. */
export function ollamaUrlPermitted(url: string | undefined, local: string[], allowed: string[]): boolean {
  return isLocalOllamaUrl(url, local) || allowed.includes(ollamaOrigin(url));
}
