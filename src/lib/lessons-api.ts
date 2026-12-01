/** Lesson curation through the runtime (plan D4). Lessons live in each role's member memory. */
import { apiFetch } from "./api-fetch";
import { getAgentRuntime } from "./runtime-urls";

export interface Lesson {
  key: string;
  lesson: string;
  trigger?: string;
  situation?: string;
  evidence_ref?: string;
  confidence?: number;
  created?: number;
  pinned?: boolean;
  retired?: boolean;
  promoted_to?: string[];
}

export interface Promotion { target: "team" | "project"; where: string; before: string; after: string; changed: boolean; dry_run: boolean }

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

async function call<T>(path: string, init: RequestInit = {}): Promise<Result<T>> {
  try {
    const r = await apiFetch(`${getAgentRuntime()}/api/v1/lessons${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(10000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const d = data?.detail;
      const error = typeof d === "string" ? d : Array.isArray(d?.issues) ? d.issues.join("; ") : `The runtime refused this (HTTP ${r.status}).`;
      return { ok: false, error };
    }
    return { ok: true, value: data as T };
  } catch (e) {
    return { ok: false, error: `Couldn't reach the runtime: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const enc = encodeURIComponent;
export const listLessons = (role: string) => call<{ agent_ref: string; lessons: Lesson[] }>(`/${enc(role)}`);
export const editLesson = (role: string, key: string, patch: Partial<Pick<Lesson, "lesson" | "situation" | "pinned" | "retired">>) =>
  call<Lesson>(`/${enc(role)}/${enc(key)}`, { method: "PATCH", body: JSON.stringify(patch) });
export const deleteLesson = (role: string, key: string) => call<{ deleted: Lesson }>(`/${enc(role)}/${enc(key)}`, { method: "DELETE" });
export const restoreLesson = (role: string, lesson: Lesson) =>
  call<Lesson>(`/${enc(role)}/restore`, { method: "POST", body: JSON.stringify({ lesson }) });
export const promoteLesson = (role: string, key: string, body: { target: "team" | "project"; team_ref?: string; project_root?: string; dry_run: boolean }) =>
  call<Promotion>(`/${enc(role)}/${enc(key)}/promote`, { method: "POST", body: JSON.stringify(body) });
