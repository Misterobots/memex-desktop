import type { MessageEvent } from "../../types/memex";

export function thinkingText(event: MessageEvent): string | undefined {
  const outer = event.data ?? {};
  const nested = outer.data && typeof outer.data === "object" ? outer.data as Record<string, unknown> : {};
  const data = { ...nested, ...outer };
  if (data.type === "generation_delta") return data.channel === "thinking" && typeof data.text === "string" ? data.text : undefined;
  if (data.safe_summary === true) return undefined;
  if (event.type === "thought" || data.type === "thought" || data.type === "thinking" || data.event_type === "thought" || data.event_type === "thinking") return event.content + "\n\n";
  return undefined;
}

/** Display the local provider's published thinking output without interpreting it. */
export function ModelThinking({ events, inline = false }: { events: MessageEvent[]; inline?: boolean }) {
  const parts: string[] = [];
  for (const event of events) {
    const text = thinkingText(event);
    if (text !== undefined) parts.push(text);
  }
  if (!parts.length) return null;
  if (inline) return <div className="my-2 whitespace-pre-wrap break-words text-sm text-text/90">{parts.join("")}</div>;
  return <details className="my-2 text-sm" aria-label="Model thinking">
    <summary className="cursor-pointer text-muted">Model thinking</summary>
    <div className="mt-2 whitespace-pre-wrap break-words text-muted">{parts.join("")}</div>
  </details>;
}

/** Coalesce adjacent published thinking fragments without crossing tool boundaries. */
export function groupThinkingEvents(events: MessageEvent[]): MessageEvent[] {
  const grouped: MessageEvent[] = [];
  for (const event of events) {
    const text = thinkingText(event);
    const previous = grouped.at(-1);
    if (text !== undefined && previous && thinkingText(previous) !== undefined) {
      grouped[grouped.length - 1] = { ...previous, data: { ...previous.data, type: "generation_delta", channel: "thinking", text: thinkingText(previous)! + text } };
    } else if (text !== undefined) {
      grouped.push({ ...event, data: { ...event.data, type: "generation_delta", channel: "thinking", text } });
    } else grouped.push(event);
  }
  return grouped;
}
