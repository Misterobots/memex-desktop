/** Mid-run messages: steer the running Code agent, or interrupt it and start over. */
import { getAgentRuntime } from "./runtime-urls";
import { apiFetch } from "./api-fetch";

/** "queue" holds the message in the renderer and sends it when the run ends. */
export type MidRunAction = "steer" | "queue" | "interrupt";

const KEY = "memex.midRunAction";

export function loadMidRunAction(): MidRunAction {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === "interrupt" || stored === "queue" ? stored : "steer";
  } catch {
    return "steer";
  }
}

export function saveMidRunAction(action: MidRunAction): void {
  try {
    localStorage.setItem(KEY, action);
  } catch { /* preference only */ }
}

/** Queue a steering message for the running Code session. False when no run took it. */
export async function sendSteer(sessionId: string, message: string): Promise<boolean> {
  try {
    const response = await apiFetch(`${getAgentRuntime()}/api/v1/dev/steer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, message }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return false;
    return ((await response.json()) as { accepted?: boolean }).accepted === true;
  } catch {
    return false;
  }
}
