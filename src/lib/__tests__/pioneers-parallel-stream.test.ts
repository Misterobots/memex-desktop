import { describe, expect, it } from "vitest";
import { normalizeSSEDelta } from "../sse-stream";
import { coalesceStreamEvents } from "../store";
import { pioneersFromEvents } from "../../components/swarm/PioneersView";
import type { MessageEvent } from "../../types/memex";

// Deltas shaped exactly as _dev_harness_stream serializes a Task sub-agent's chunks
// (data fields lifted to the top level beside the nested `data`).
function wire(worker: string, name: string, delta: Record<string, unknown>) {
  const data = { worker_id: worker, pioneer_name: name, role: "researcher", status: "running", ...(delta.data as object) };
  return { ...delta, agent_name: `${name} (researcher)`, ...data, data };
}

describe("Pioneers panel with three parallel Task workers", () => {
  it("keeps every worker listed, running, and holding its own thinking when tokens interleave", () => {
    const names = { w1: "Ada", w2: "Bob", w3: "Cy" } as const;
    const deltas: Record<string, unknown>[] = Object.entries(names).map(([id, n]) =>
      wire(id, n, { type: "agent_event", content: "Started: scan", event_type: "status", data: { task: "scan" } }));
    for (const part of ["one ", "two"]) {
      for (const [id, n] of Object.entries(names)) {
        deltas.push(wire(id, n, { type: "generation_delta", content: "", data: { channel: "thinking", text: `${n}-${part}` } }));
      }
    }
    let events: MessageEvent[] = [];
    deltas.forEach((delta, i) => {
      const normalized = normalizeSSEDelta(delta);
      if (normalized) events = coalesceStreamEvents(events, [{ ...normalized, receivedAt: 1000 + i } as MessageEvent]);
    });
    const workers = pioneersFromEvents(events);
    expect(workers.map((w) => [w.pioneer_name, w.state])).toEqual([["Ada", "running"], ["Bob", "running"], ["Cy", "running"]]);
    for (const w of workers) {
      const thoughts = w.activities.filter((a) => a.kind === "thought").map((a) => a.text).join("");
      expect(thoughts).toBe(`${w.pioneer_name}-one ${w.pioneer_name}-two`);
    }
  });
});
