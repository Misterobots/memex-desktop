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

export type ServiceState = ConnectionStatus["agentRuntime"];

export interface ServiceHealth {
  /** Internal identifier, kept for the Details line. */
  id: "agentRuntime" | "mempalace" | "ollama";
  /** Plain name shown to the user. */
  label: string;
  state: ServiceState;
  /** One sentence: what this service is for / what is wrong. */
  summary: string;
  /** What to do next; empty when healthy. */
  fix: string;
}

export interface HealthSummary {
  /** Pill text. */
  headline: string;
  /** One sentence under the popover title. */
  explanation: string;
  services: ServiceHealth[];
}

/** Plain-language description of each service's state, for the status pill and its popover. */
export function describeHealth(
  connections: ConnectionStatus,
  streamingSessions: Record<string, boolean | undefined> = {},
): HealthSummary {
  const runtime = effectiveRuntimeStatus(connections.agentRuntime, streamingSessions);
  const pick = (ok: string, bad: string, fix: string, state: ServiceState) => ({
    summary: state === "connected" ? ok : state === "checking" ? "Checking…" : bad,
    fix: state === "disconnected" ? fix : "",
  });
  const services: ServiceHealth[] = [
    {
      id: "agentRuntime", label: "Assistant runtime", state: runtime,
      ...pick(
        "Running. This is what answers your messages.",
        "Not responding, so messages can't be answered right now.",
        "Restart Memex, or choose Check connection to try again.",
        runtime,
      ),
    },
    {
      id: "mempalace", label: "Memory", state: connections.mempalace,
      ...pick(
        "Available. Memex can remember and recall past conversations.",
        "Not available. Memex still works, but won't remember across chats.",
        "Check that the memory service is running, then choose Check connection.",
        connections.mempalace,
      ),
    },
    {
      id: "ollama", label: "Local models (Ollama)", state: connections.ollama,
      ...pick(
        // Reachable if ANY allowed Ollama engine answers; say which one.
        connections.ollamaDetail?.ollamaVia
          ? `Available — Ollama: ${connections.ollamaDetail.ollamaVia}. Models on this computer can be used.`
          : "Available. Models on this computer can be used.",
        "Not reachable. Models on this computer can't be used; cloud models still work.",
        // "Start Ollama" only when no Ollama engine exists or answers; if a configured
        // engine (e.g. a GPU lane) is down, the main process names it and where to fix it.
        connections.ollamaDetail?.ollamaFix || "Start Ollama, then choose Check connection.",
        connections.ollama,
      ),
    },
  ];
  const limited = runtime === "connected" && (connections.mempalace !== "connected" || connections.ollama !== "connected");
  const headline = runtime === "connected" ? (limited ? "Connected · limited" : "Connected") : runtime === "checking" ? "Checking…" : "Runtime unavailable";
  const explanation = runtime !== "connected"
    ? (runtime === "checking" ? "Memex is checking its connections." : "Memex can't reach its runtime, so it can't answer messages.")
    : limited ? "Memex is working, but some optional services aren't available." : "Everything Memex needs is running.";
  return { headline, explanation, services };
}
