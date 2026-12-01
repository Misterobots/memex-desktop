import type { ChatMessage, ExperienceId, MessageEvent, Session } from "../types/memex";
import { outputsFromEvents, outputEventTypes, type WorkspaceOutput } from "./workspace-outputs";

/** The conversation buckets Studio makes things in. */
export const STUDIO_EXPERIENCES: ExperienceId[] = ["product_design", "sites", "design"];

export interface LibraryItem {
  /** Stable across renders: message id plus position within the message. */
  id: string;
  name: string;
  sessionId: string;
  sessionTitle: string;
  experience: ExperienceId;
  /** What it is, in the user's words. */
  type: "Page" | "Image" | "Video" | "Audio" | "File";
  timestamp: number;
  output: WorkspaceOutput;
  /** The single event that carries this output, so it can be previewed on its own. */
  event: MessageEvent;
}

const typeOf = (output: WorkspaceOutput): LibraryItem["type"] => {
  if (output.html) return "Page";
  if (output.mimeType?.startsWith("image/")) return "Image";
  if (output.mimeType?.startsWith("video/")) return "Video";
  if (output.mimeType?.startsWith("audio/")) return "Audio";
  return "File";
};

const isOutputEvent = (event: MessageEvent) => outputEventTypes.includes(String(event.data?.type ?? event.type));

/** Everything Studio has produced, newest first, found in the saved conversations. */
export function libraryItems(sessions: Session[]): LibraryItem[] {
  const items: LibraryItem[] = [];
  for (const session of sessions) {
    if (!STUDIO_EXPERIENCES.includes(session.experience)) continue;
    for (const message of session.messages as ChatMessage[]) {
      if (message.role !== "assistant") continue;
      let position = 0;
      for (const event of message.events ?? []) {
        if (!isOutputEvent(event)) continue;
        const [output] = outputsFromEvents([event]);
        if (!output) continue;
        items.push({
          id: `${message.id}:${position++}`,
          name: output.name,
          sessionId: session.id,
          sessionTitle: session.title,
          experience: session.experience,
          type: typeOf(output),
          timestamp: message.timestamp,
          output,
          event,
        });
      }
    }
  }
  return items.sort((a, b) => b.timestamp - a.timestamp);
}
