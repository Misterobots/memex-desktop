import type { AppTab, ExperienceId, Session } from "../types/memex";
import { useStore } from "./store";
import { studioKindForExperience } from "./studio";

/** Where a session lives, so opening it lands on the thing it names. */
export const TAB_FOR_EXPERIENCE: Record<ExperienceId, AppTab> = {
  chat: "chat", code: "dev", research: "chat", goals: "goals",
  product_design: "studio", sites: "studio", design: "studio",
};

export interface SessionHit {
  session: Session;
  /** "title" when the title matched; otherwise a snippet of the message text that did. */
  matchedIn: "title" | "message";
  snippet: string;
  score: number;
}

const SNIPPET_RADIUS = 40;

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - SNIPPET_RADIUS);
  const end = Math.min(text.length, index + length + SNIPPET_RADIUS);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
}

/** Case-insensitive search over conversation titles AND message text, newest activity first. */
export function searchSessions(sessions: Session[], query: string, limit = 8): SessionHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SessionHit[] = [];
  for (const session of sessions) {
    const title = session.title ?? "";
    const titleAt = title.toLowerCase().indexOf(q);
    if (titleAt >= 0) {
      hits.push({ session, matchedIn: "title", snippet: title, score: 2 });
      continue;
    }
    for (const message of session.messages) {
      const at = (message.content ?? "").toLowerCase().indexOf(q);
      if (at >= 0) {
        hits.push({ session, matchedIn: "message", snippet: snippetAround(message.content, at, q.length), score: 1 });
        break;
      }
    }
  }
  hits.sort((a, b) => b.score - a.score || (b.session.updatedAt ?? b.session.createdAt) - (a.session.updatedAt ?? a.session.createdAt));
  return hits.slice(0, limit);
}

/** Make a session the active one and navigate to its workspace. */
export function openSession(session: Session): void {
  const s = useStore.getState();
  s.setCwd(session.experience === "code" ? (session.workspaceKey ?? null) : null);
  s.setActiveSession(session.id);
  const kind = studioKindForExperience(session.experience);
  if (kind) s.setStudioKind(kind);
  s.setActiveTab(TAB_FOR_EXPERIENCE[session.experience] ?? "chat");
}
