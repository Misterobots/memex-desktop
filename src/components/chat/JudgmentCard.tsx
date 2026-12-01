import { useCallback, useEffect, useState } from "react";
import { judgeProof, listRunProofs, type RunProof } from "../../lib/judgments-api";

/**
 * Accept or reject a run's candidate proofs (plan F3). A verifier PASS is a candidate, never acceptance:
 * the run stays "awaiting judgment" until a judgment is recorded here (or by the judge agent, when the
 * team's policy says so). Shown beside SessionSummary, which stays read-only.
 */
export function JudgmentCard({ runId, evidenceIds = [], onJudged }: {
  runId: string;
  evidenceIds?: string[];
  onJudged?: (verdict: "accept" | "reject", proofId: string) => void;
}) {
  const [proofs, setProofs] = useState<RunProof[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await listRunProofs(runId);
    if (result.ok) setProofs(result.proofs);
    else setError("Couldn't load this run's proofs from the runtime.");
    setLoaded(true);
  }, [runId]);

  useEffect(() => { void load(); }, [load]);

  const decide = async (proof: RunProof, verdict: "accept" | "reject") => {
    setBusy(proof.proof_id);
    setError(null);
    const result = await judgeProof(proof.proof_id, verdict, note);
    setBusy(null);
    if (!result.ok) { setError(`Couldn't record your judgment: ${result.error ?? "unknown error"}`); return; }
    onJudged?.(verdict, proof.proof_id);
    setNote("");
    await load();
  };

  if (!loaded || proofs.length === 0) return null;
  const pending = proofs.filter((p) => p.acceptance === "candidate");

  return (
    <section aria-label="Judgment" className="rounded-lg border border-accent2/40 bg-accent2/5 px-3 py-2.5 text-xs">
      <h3 className="mb-1 font-medium text-text">{pending.length ? "Awaiting your judgment" : "Judgment recorded"}</h3>
      {pending.length > 0 && <p className="mb-2 text-muted">The verifier passed this work. That is a candidate, not acceptance: accept it if it meets your goal, or reject it.</p>}
      <ul className="space-y-2">
        {proofs.map((proof) => (
          <li key={proof.proof_id} className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-text/90">{proof.artifact_type} by {proof.created_by}: {proof.verdict}</span>
              <span className={proof.acceptance === "accepted" ? "text-green" : proof.acceptance === "rejected" ? "text-red-400" : "text-accent2"}>
                {proof.acceptance}
                {proof.judgment ? ` by ${proof.judgment.judged_by === "user" ? "you" : "the judge agent"}` : ""}
              </span>
            </div>
            {(proof.evidence_path || evidenceIds.length > 0) && (
              <div className="text-[11px] text-muted">
                Evidence:
                {proof.evidence_path && <> <code title={proof.evidence_path} className="break-all text-text/80">{proof.evidence_path.split(/[\\/]/).pop()}</code></>}
                {evidenceIds.map((id) => <code key={id} className="ml-1 rounded bg-surface2 px-1 text-text/80">{id}</code>)}
              </div>
            )}
            {proof.judgment?.evidence && <p className="text-[11px] text-muted">Note: {proof.judgment.evidence}</p>}
            {proof.acceptance === "candidate" && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button type="button" disabled={busy !== null} onClick={() => void decide(proof, "accept")}
                  className="rounded-md border border-green/50 px-2.5 py-1 text-green hover:bg-green/10 disabled:opacity-50">Accept</button>
                <button type="button" disabled={busy !== null} onClick={() => void decide(proof, "reject")}
                  className="rounded-md border border-red-400/50 px-2.5 py-1 text-red-400 hover:bg-red-400/10 disabled:opacity-50">Reject</button>
                <input aria-label="Judgment note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why (optional)"
                  className="min-w-0 flex-1 rounded-md border border-border/60 bg-transparent px-2 py-1 text-text placeholder:text-faint" />
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-2 text-red-300">{error}</p>}
    </section>
  );
}
