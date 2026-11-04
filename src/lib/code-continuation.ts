import type { MessageEvent } from "../types/memex";

const CONTINUE_PROMPT = /^(?:(?:please\s+)?continue|(?:please\s+)?resume|keep going|keep working|pick it back up|pick this back up|continue the task|resume the task|let(?:'s| us) continue)[.!\s]*$/i;
const MAX_CONTEXT_CHARS = 12_000;
const MAX_TOOL_OUTPUT_CHARS = 2_000;

export function isCodeContinuationPrompt(value: string): boolean {
  return CONTINUE_PROMPT.test(value.trim());
}

function clipped(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const head = Math.ceil(limit * 0.65);
  const tail = limit - head;
  return `${value.slice(0, head)}\n… ${value.length - limit} characters omitted from continuation context …\n${value.slice(-tail)}`;
}

function payloadText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return undefined;
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

/**
 * Restore the last Code turn's observable work when a user sends a short
 * continuation. Model thinking is deliberately omitted; tool inputs/results,
 * worker status, progress, errors, and task-plan updates are retained.
 */
export function codeContinuationContext(events: MessageEvent[]): string {
  const lines: string[] = [
    "[Recovered Code work context from the same session and workspace]",
    "This is recorded tool/progress evidence, not a request to repeat completed actions.",
  ];
  const seen = new Set<string>();

  for (const event of events) {
    const data = event.data ?? {};
    const type = String(data.type ?? event.type);
    const eventType = String(data.event_type ?? "");
    if (type === "generation_delta" || type === "thinking" || type === "thought" || event.type === "thought") continue;

    const isToolStart = event.type === "tool_call_start" || type === "tool_start";
    const isToolResult = event.type === "tool_call_result" || type === "tool_result" || eventType === "tool_result";
    if (isToolStart || isToolResult) {
      const name = String(data.tool_name ?? data.name ?? "tool");
      const callId = typeof data.tool_call_id === "string" ? ` (${data.tool_call_id})` : "";
      if (isToolStart) {
        const input = payloadText(data.tool_input ?? data.input ?? data.arguments ?? data.command);
        const entry = `TOOL CALL ${name}${callId}${input ? `\nInput:\n${clipped(input, 1200)}` : ""}`;
        if (!seen.has(entry)) { lines.push(entry); seen.add(entry); }
      }
      if (isToolResult) {
        const output = payloadText(data.tool_output ?? data.output ?? data.result ?? event.content);
        const entry = `TOOL RESULT ${name}${callId}${output ? `\nOutput:\n${clipped(output, MAX_TOOL_OUTPUT_CHARS)}` : ""}`;
        if (!seen.has(entry)) { lines.push(entry); seen.add(entry); }
      }
      continue;
    }

    if (type === "model_metadata" || type === "stream_complete" || type === "stream_started") continue;
    if (event.type === "message" || event.type === "response" || event.type === "artifact") continue;

    const content = typeof event.content === "string" ? event.content.trim() : "";
    if (!content || /^(?:Still waiting|Waiting for|The runtime is still waiting|Response stream ended)/i.test(content)) continue;
    const worker = String(data.pioneer_name ?? event.pioneer_name ?? data.agent_name ?? event.agent_name ?? "").trim();
    const label = type === "error" || eventType === "error" || /^error:/i.test(content)
      ? "ERROR"
      : data.worker_id || worker ? `WORKER${worker ? ` ${worker}` : ""} ${String(data.status ?? data.state ?? "update")}`
      : type === "todo" ? "TASK PLAN"
      : "PROGRESS";
    const entry = `${label}: ${content}`;
    if (!seen.has(entry)) { lines.push(entry); seen.add(entry); }
  }

  if (lines.length === 2) return "";
  return clipped(lines.join("\n\n"), MAX_CONTEXT_CHARS);
}
