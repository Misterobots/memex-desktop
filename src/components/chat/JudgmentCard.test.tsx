// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listRunProofs = vi.fn();
const judgeProof = vi.fn();
vi.mock("../../lib/judgments-api", () => ({
  listRunProofs: (...a: unknown[]) => listRunProofs(...a),
  judgeProof: (...a: unknown[]) => judgeProof(...a),
}));

import { JudgmentCard } from "./JudgmentCard";

const proof = (acceptance: string, judgment: unknown = null) => ({
  proof_id: "p1", artifact_type: "review", verdict: "pass", created_by: "verifier",
  coordination_id: "r1", evidence_path: null, acceptance, judgment,
});

describe("JudgmentCard", () => {
  afterEach(cleanup);
  beforeEach(() => { listRunProofs.mockReset(); judgeProof.mockReset(); });

  it("records an accept with the note and reloads", async () => {
    listRunProofs.mockResolvedValueOnce({ ok: true, proofs: [proof("candidate")] })
      .mockResolvedValueOnce({ ok: true, proofs: [proof("accepted", { judged_by: "user", evidence: "looks right" })] });
    judgeProof.mockResolvedValue({ ok: true });
    const onJudged = vi.fn();
    render(<JudgmentCard runId="r1" evidenceIds={["call_abc"]} onJudged={onJudged} />);
    expect(await screen.findByText("Awaiting your judgment")).toBeTruthy();
    expect(screen.getByText("call_abc")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Judgment note"), { target: { value: "looks right" } });
    fireEvent.click(screen.getByText("Accept"));
    await waitFor(() => expect(judgeProof).toHaveBeenCalledWith("p1", "accept", "looks right"));
    expect(onJudged).toHaveBeenCalledWith("accept", "p1");
    expect(await screen.findByText("Judgment recorded")).toBeTruthy();
    expect(screen.queryByText("Accept")).toBeNull();
  });

  it("records a reject and shows a failure without claiming success", async () => {
    listRunProofs.mockResolvedValue({ ok: true, proofs: [proof("candidate")] });
    judgeProof.mockResolvedValue({ ok: false, error: "already judged" });
    const onJudged = vi.fn();
    render(<JudgmentCard runId="r1" onJudged={onJudged} />);
    fireEvent.click(await screen.findByText("Reject"));
    expect((await screen.findByRole("alert")).textContent).toContain("already judged");
    expect(judgeProof).toHaveBeenCalledWith("p1", "reject", "");
    expect(onJudged).not.toHaveBeenCalled();
  });

  it("renders nothing for a run without proofs", async () => {
    listRunProofs.mockResolvedValue({ ok: true, proofs: [] });
    const { container } = render(<JudgmentCard runId="r1" />);
    await waitFor(() => expect(listRunProofs).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});
