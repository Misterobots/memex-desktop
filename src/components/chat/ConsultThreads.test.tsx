// @vitest-environment jsdom
/** Plan G4: expert consult threads render from a run's events, including clarifications and failures. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { RunEvent } from "../../types/memex";
import { ConsultThreads, consultThreads } from "./ConsultThreads";

afterEach(cleanup);

let seq = 0;
const ev = (payload: Record<string, unknown>): RunEvent => ({ runId: "r", seq: seq++, type: "status", ts: "", payload });
const BLOCK = { ASSESSMENT: "VAT applies.", GUIDANCE: "Charge VAT.", REFERENCES: "docs/vat.md", RISKS: "reverse charge", CONFIDENCE: "high", "OUTSIDE MY DOMAIN": "none" };

const EVENTS = [
  ev({ type: "expert_consult", consult_id: "consult-aaaa0001", expert: "user:tax", caller: "w1", status: "asked", question: "Is VAT due?" }),
  ev({ type: "agent_event", content: "noise" }),
  ev({ type: "expert_consult", consult_id: "consult-aaaa0001", expert: "user:tax", caller: "w1", status: "clarifying", question: "Which country?" }),
  ev({ type: "expert_consult", consult_id: "consult-aaaa0001", expert: "user:tax", caller: "w1", status: "answered", block: BLOCK }),
  ev({ type: "expert_consult", consult_id: "consult-bbbb0002", expert: "user:tax", caller: "debate", status: "answered", question: "Round 1 (positions)", block: BLOCK }),
  ev({ type: "expert_consult", consult_id: "consult-cccc0003", expert: "user:law", caller: "w2", status: "asked", question: "Is this legal?" }),
  ev({ type: "expert_consult", consult_id: "consult-cccc0003", expert: "user:law", caller: "w2", status: "failed" }),
];

describe("consultThreads", () => {
  it("groups events into threads with their clarifications and answer", () => {
    const threads = consultThreads(EVENTS);
    expect(threads.map(t => [t.consultId, t.status])).toEqual([
      ["consult-aaaa0001", "answered"], ["consult-bbbb0002", "answered"], ["consult-cccc0003", "failed"],
    ]);
    expect(threads[0]).toMatchObject({ question: "Is VAT due?", clarifications: ["Which country?"], caller: "w1" });
    expect(threads[0]!.block?.GUIDANCE).toBe("Charge VAT.");
  });
});

describe("ConsultThreads", () => {
  it("renders each thread, debate advisors included", () => {
    render(<ConsultThreads events={EVENTS} />);
    expect(screen.getByText("w1 → user:tax")).toBeTruthy();
    expect(screen.getByText("Debate → user:tax")).toBeTruthy();
    expect(screen.getByText("Expert asked: Which country?")).toBeTruthy();
    expect(screen.getAllByText("Charge VAT.")).toHaveLength(2);
    expect(screen.getByText(/didn't give a usable answer/)).toBeTruthy();
  });

  it("says so when no expert was consulted", () => {
    render(<ConsultThreads events={[ev({ type: "agent_event" })]} />);
    expect(screen.getByText("No expert was consulted in this run.")).toBeTruthy();
  });
});
