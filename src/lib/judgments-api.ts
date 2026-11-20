/** Proofs and judgments of a run (plans F2, F3). A candidate is never accepted without a judgment. */
import { getAgentRuntime } from "./runtime-urls";
import { apiFetch } from "./api-fetch";

export type Acceptance = "candidate" | "accepted" | "rejected";

export interface RunProof {
  proof_id: string;
  coordination_id: string;
  item_id?: string | null;
  artifact_type: string;
  verdict: string;
  created_by: string;
  evidence_path?: string | null;
  created_at: number;
  acceptance: Acceptance;
  judgment?: { verdict: "accept" | "reject"; judged_by: "user" | "judge_agent"; judge_id: string; evidence?: string | null; at: number } | null;
}

export async function listRunProofs(runId: string): Promise<{ proofs: RunProof[]; ok: boolean }> {
  try {
    const r = await apiFetch(`${getAgentRuntime()}/api/v1/work-items/runs/${encodeURIComponent(runId)}/proofs`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return { proofs: [], ok: false };
    const data = await r.json();
    const proofs = Array.isArray(data?.proofs)
      ? data.proofs.filter((p: unknown): p is RunProof => !!p && typeof (p as RunProof).proof_id === "string")
      : [];
    return { proofs, ok: true };
  } catch {
    return { proofs: [], ok: false };
  }
}

export interface JudgeResult { ok: boolean; status: number; error?: string; runStatus?: string }

export async function judgeProof(proofId: string, verdict: "accept" | "reject", evidence?: string): Promise<JudgeResult> {
  try {
    const r = await apiFetch(`${getAgentRuntime()}/api/v1/work-items/proofs/${encodeURIComponent(proofId)}/judgment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verdict, evidence: evidence?.trim() || undefined }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, status: r.status, error: typeof data?.detail === "string" ? data.detail : `HTTP ${r.status}` };
    return { ok: true, status: r.status, runStatus: data?.run_status };
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) };
  }
}
