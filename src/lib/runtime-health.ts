import type { ConnectionStatus } from "../types/memex";

/**
 * An active stream is proof the runtime is reachable. The health probe can time
 * out while the runtime is busy serving that very run, so a failed or pending
 * probe must not read "Runtime unavailable" while a reply is streaming.
 */
export function effectiveRuntimeStatus(
  probe: ConnectionStatus["agentRuntime"],
  streamingSessions: Record<string, boolean | undefined>,
): ConnectionStatus["agentRuntime"] {
  if (probe === "connected") return probe;
  return Object.values(streamingSessions).some(Boolean) ? "connected" : probe;
}
