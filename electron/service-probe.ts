/**
 * Where Memex looks for services it was not told about.
 *
 * Nothing here names a machine. Candidates come from loopback, from the addresses
 * the user's own profiles and routing table already hold, and — only when the
 * guided setup asks for it — from the private subnets this computer is actually on.
 *
 * Deliberately free of `electron` imports so it stays unit-testable; the network
 * and the interface table are injected.
 */
import type { NetworkInterfaceInfo } from "os";

export const OLLAMA_PORT = 11434;
export const MEMPALACE_PORT = 8200;
export const HARNESS_PORT = 8008;

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean }>;

export const stripSlash = (url: string): string => url.trim().replace(/\/+$/, "");

/** This machine, over both address families (a WSL/Docker relay may listen on only one). */
export function loopbackCandidates(port: number): string[] {
  return [`http://[::1]:${port}`, `http://127.0.0.1:${port}`];
}

/**
 * Every other host on each private IPv4 /24 this computer has an address on.
 * A /24 is what a home or small-office LAN is; a larger subnet is not swept, because
 * walking 65k addresses to find a service is a port scan nobody asked for.
 */
export function lanCandidates(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  port: number,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of Object.values(interfaces)) {
    for (const info of list ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      const parts = info.address.split(".").map(Number);
      if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) continue;
      const [a, b, c, self] = parts as [number, number, number, number];
      const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
      if (!isPrivate) continue;
      for (let host = 1; host <= 254; host++) {
        if (host === self) continue;
        const url = `http://${a}.${b}.${c}.${host}:${port}`;
        if (!seen.has(url)) { seen.add(url); out.push(url); }
      }
    }
  }
  return out;
}

/** The first candidate whose `path` answers OK, probing `concurrency` at a time. */
export async function probeFirst(opts: {
  candidates: string[];
  path: string;
  fetchFn: FetchLike;
  timeoutMs?: number;
  concurrency?: number;
}): Promise<string | null> {
  const { candidates, path, fetchFn, timeoutMs = 1_000, concurrency = 48 } = opts;
  let found: string | null = null;
  let next = 0;
  const worker = async () => {
    while (found === null) {
      const index = next++;
      if (index >= candidates.length) return;
      const base = candidates[index]!;
      try {
        const res = await fetchFn(`${base}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
        if (res.ok && found === null) found = base;
      } catch { /* not there */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, worker));
  return found;
}

/**
 * Hosts to ask about loaded Ollama models: the active profile, this machine, and
 * whatever else the user has configured — other profiles and routing-table lanes.
 * Replaces a list that carried two addresses from one particular house.
 */
export function ollamaHosts(sources: {
  active?: string;
  profiles?: Array<{ ollama?: string }>;
  engines?: Record<string, { kind?: string; baseUrl?: string } | undefined>;
}): string[] {
  const hosts: string[] = [];
  const add = (url?: string) => { if (url && url.trim()) hosts.push(stripSlash(url)); };
  add(sources.active);
  for (const url of loopbackCandidates(OLLAMA_PORT)) add(url);
  for (const profile of sources.profiles ?? []) add(profile.ollama);
  for (const engine of Object.values(sources.engines ?? {})) if (engine?.kind === "ollama") add(engine.baseUrl);
  return Array.from(new Set(hosts));
}
