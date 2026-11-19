/** Work items of a coordinated run, from the runtime's durable store (plan C4). */
import { getAgentRuntime } from "./runtime-urls";
import { apiFetch } from "./api-fetch";

export type WorkItemState =
  | "open" | "claimed" | "blocked" | "handed_off" | "done" | "denied" | "canceled" | "superseded" | "escalated";

export interface WorkItemTransition {
  seq: number;
  from_state: WorkItemState | null;
  to_state: WorkItemState;
  actor: string;
  reason: string;
  note?: string | null;
  at: number;
}

export interface WorkItem {
  item_id: string;
  parent_id?: string | null;
  title: string;
  body: string;
  destination: string;
  state: WorkItemState;
  claimed_by?: string | null;
  blocked_on?: string | null;
  closure_reason?: string | null;
  result_block?: Record<string, string> | null;
  origin: string;
  created_at: number;
  updated_at: number;
  transitions: WorkItemTransition[];
}

export const TERMINAL_WORK_ITEM_STATES: ReadonlySet<WorkItemState> =
  new Set(["done", "handed_off", "denied", "canceled", "superseded", "escalated"]);

function normalize(value: unknown): WorkItem | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.item_id !== "string" || typeof item.title !== "string" || typeof item.state !== "string") return null;
  const transitions = Array.isArray(item.transitions)
    ? item.transitions.filter((t): t is WorkItemTransition => !!t && typeof t === "object" && typeof (t as WorkItemTransition).to_state === "string")
    : [];
  return {
    ...(item as unknown as WorkItem),
    body: typeof item.body === "string" ? item.body : "",
    destination: typeof item.destination === "string" ? item.destination : "",
    origin: typeof item.origin === "string" ? item.origin : "",
    transitions: [...transitions].sort((a, b) => a.seq - b.seq),
  };
}

export interface RunWorkItemsResult { items: WorkItem[]; ok: boolean; status: number }

export async function getRunWorkItems(runId: string): Promise<RunWorkItemsResult> {
  try {
    const r = await apiFetch(`${getAgentRuntime()}/api/v1/work-items/runs/${encodeURIComponent(runId)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return { items: [], ok: false, status: r.status };
    const data = await r.json();
    const items = Array.isArray(data?.items) ? data.items.map(normalize).filter((i: WorkItem | null): i is WorkItem => !!i) : [];
    return { items, ok: true, status: r.status };
  } catch {
    return { items: [], ok: false, status: 0 };
  }
}
