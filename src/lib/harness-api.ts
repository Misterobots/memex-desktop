/** External harnesses (plans H1–H3): consent and write-only credentials, through the runtime. */
import { apiFetch } from "./api-fetch";
import { getAgentRuntime } from "./runtime-urls";

export type HarnessRuntime = "claude-code" | "codex";
export interface HarnessState { consent: boolean; credential: boolean; provider: string; notice: string; version: string }
export interface HarnessStatus { harnesses: Record<HarnessRuntime, HarnessState>; image: string; caps: { max_turns: number; budget_usd: number; wall_clock_min: number } }

export const HARNESS_LABEL: Record<HarnessRuntime, string> = { "claude-code": "Claude Code", codex: "Codex" };

async function call<T>(path: string, init: RequestInit = {}): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    const r = await apiFetch(`${getAgentRuntime()}/api/v1/harness${path}`, {
      ...init, headers: { "Content-Type": "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(10000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: typeof data?.detail === "string" ? data.detail : `HTTP ${r.status}` };
    return { ok: true, value: data as T };
  } catch (e) {
    return { ok: false, error: `Couldn't reach the runtime: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export const harnessStatus = () => call<HarnessStatus>("");
export const giveConsent = (rt: HarnessRuntime) => call(`/consent/${rt}`, { method: "PUT" });
export const revokeConsent = (rt: HarnessRuntime) => call(`/consent/${rt}`, { method: "DELETE" });
export const saveHarnessKey = (rt: HarnessRuntime, apiKey: string) => call(`/credentials/${rt}`, { method: "PUT", body: JSON.stringify({ api_key: apiKey }) });
export const deleteHarnessKey = (rt: HarnessRuntime) => call(`/credentials/${rt}`, { method: "DELETE" });
