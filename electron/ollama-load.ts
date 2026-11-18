/**
 * Warm a model into VRAM on the Ollama host that actually holds it.
 *
 * The caller may name the host (the picker knows which engine a row came from). A named host
 * is used alone, and only if it is one of the hosts this desktop already knows about, so the
 * renderer cannot point the loader at an arbitrary address. Without a host, the known hosts
 * are tried in order, and an unreachable one is skipped after a short probe instead of being
 * waited on for the full load timeout.
 */
export interface LoadAttempt { host: string; outcome: "loaded" | "missing" | "unreachable" | "error"; detail?: string }
export interface LoadResult { ok: boolean; host?: string; error?: string; sizeVram?: number; attempts: LoadAttempt[] }

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string>;
}>;

const stripSlash = (url: string) => url.trim().replace(/\/+$/, "");

export async function loadModelOnHost(
  model: string,
  knownHosts: string[],
  preferredHost: string | undefined,
  fetcher: Fetch,
  timeouts = { probeMs: 3000, loadMs: 120_000 },
): Promise<LoadResult> {
  const clean = model.replace(/^ollama\//, "").trim();
  if (!clean) return { ok: false, error: "No model specified", attempts: [] };

  const known = knownHosts.map(stripSlash);
  let hosts = known;
  if (preferredHost) {
    const wanted = stripSlash(preferredHost);
    if (!known.includes(wanted)) return { ok: false, error: "That Ollama address is not one this app is configured to use.", attempts: [] };
    hosts = [wanted];
  }

  const attempts: LoadAttempt[] = [];
  for (const host of hosts) {
    // Reachability first, so a machine that is off costs seconds rather than the whole load timeout.
    try {
      const probe = await fetcher(`${host}/api/tags`, { signal: AbortSignal.timeout(timeouts.probeMs) });
      if (!probe.ok) {
        attempts.push({ host, outcome: "error", detail: `Model inventory returned HTTP ${probe.status}` });
        continue;
      }
    } catch {
      attempts.push({ host, outcome: "unreachable" });
      continue;
    }
    try {
      const response = await fetcher(`${host}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: clean, prompt: "", stream: false, keep_alive: "10m" }),
        signal: AbortSignal.timeout(timeouts.loadMs),
      });
      if (response.ok) {
        const result = await response.json() as { done?: boolean; error?: string } | null;
        if (!result || result.error || result.done !== true) {
          attempts.push({ host, outcome: "error", detail: typeof result?.error === "string" ? result.error.slice(0, 200) : "Ollama did not confirm load completion" });
          continue;
        }
        const resident = await fetcher(`${host}/api/ps`, { signal: AbortSignal.timeout(timeouts.probeMs) });
        if (!resident.ok) throw new Error(`Could not verify loaded models (HTTP ${resident.status})`);
        const inventory = await resident.json() as { models?: Array<{ name?: string; model?: string; size_vram?: number }> };
        const canonical = (name: string) => name.includes(":") ? name : `${name}:latest`;
        const loaded = inventory?.models?.find((entry) => [entry.name, entry.model].some((name) => typeof name === "string" && canonical(name) === canonical(clean)));
        if (!loaded) throw new Error("Ollama completed the request, but the model is not resident. Check host memory and server logs.");
        attempts.push({ host, outcome: "loaded" });
        return { ok: true, host, attempts, ...(typeof loaded.size_vram === "number" && Number.isFinite(loaded.size_vram) && loaded.size_vram >= 0 ? { sizeVram: loaded.size_vram } : {}) };
      }
      const detail = (await response.text().catch(() => "")).slice(0, 200);
      attempts.push({ host, outcome: response.status === 404 ? "missing" : "error", detail: detail || `HTTP ${response.status}` });
    } catch (error) {
      attempts.push({ host, outcome: "error", detail: error instanceof Error ? error.message.slice(0, 200) : "request failed" });
    }
  }
  return { ok: false, error: explain(clean, attempts), attempts };
}

/** A reason a person can act on, built from what each host said. */
export function explain(model: string, attempts: LoadAttempt[]): string {
  if (attempts.length === 0) return "No Ollama host is configured.";
  if (attempts.every((a) => a.outcome === "unreachable")) {
    return `Could not reach Ollama (${attempts.map((a) => a.host).join(", ")}). Is it running?`;
  }
  const error = attempts.find((a) => a.outcome === "error");
  if (error) return `Ollama at ${error.host} could not load ${model}: ${error.detail ?? "unknown error"}`;
  return `${model} is not installed on ${attempts.filter((a) => a.outcome === "missing").map((a) => a.host).join(", ")}. Pull or import it first.`;
}
