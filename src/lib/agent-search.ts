/**
 * Global search over Agent Builder content (plan D4): agent and team specs, and each role's lessons.
 * The palette calls `searchAgentContent`; picking a hit records where to land with `requestAgentsTarget`,
 * which the Agents view (and its Teams / Lessons tabs) read once when they mount.
 */
import { SPEC_ROLES } from "./deck-format";
import { listLessons, type Lesson } from "./lessons-api";
import { listSpecs, type SpecSummary } from "./specs-api";

export type AgentHit =
  | { kind: "agent"; spec: SpecSummary }
  | { kind: "team"; spec: SpecSummary }
  | { kind: "lesson"; role: string; lesson: Lesson };

type Corpus = { agents: SpecSummary[]; teams: SpecSummary[]; lessons: Array<{ role: string; lesson: Lesson }> };
const TTL_MS = 60_000;
let cache: { at: number; corpus: Promise<Corpus> } | null = null;

async function load(): Promise<Corpus> {
  const [specs, ...perRole] = await Promise.all([listSpecs(), ...SPEC_ROLES.map((r) => listLessons(r))]);
  const lessons = perRole.flatMap((r, i) => r.ok ? r.value.lessons.filter((l) => !l.retired).map((lesson) => ({ role: SPEC_ROLES[i], lesson })) : []);
  return specs.ok ? { agents: specs.value.agents, teams: specs.value.teams, lessons } : { agents: [], teams: [], lessons };
}

/** Test hook: drop the cached specs and lessons. */
export function resetAgentSearch(): void { cache = null; }

export async function searchAgentContent(query: string, limit = 6): Promise<AgentHit[]> {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  if (!cache || Date.now() - cache.at > TTL_MS) cache = { at: Date.now(), corpus: load().catch(() => ({ agents: [], teams: [], lessons: [] })) };
  const c = await cache.corpus;
  const has = (...fields: Array<string | undefined>) => {
    const text = fields.filter(Boolean).join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const hits: AgentHit[] = [
    ...c.teams.filter((s) => has(s.name, s.ref, s.id)).map((spec) => ({ kind: "team" as const, spec })),
    ...c.agents.filter((s) => has(s.name, s.ref, s.id, s.role)).map((spec) => ({ kind: "agent" as const, spec })),
    ...c.lessons.filter(({ lesson }) => has(lesson.lesson, lesson.situation, lesson.trigger)).map(({ role, lesson }) => ({ kind: "lesson" as const, role, lesson })),
  ];
  return hits.slice(0, limit);
}

export type AgentsTarget = { section: "builds" | "teams" | "lessons"; ref?: string; role?: string };
let pending: AgentsTarget | null = null;
export function requestAgentsTarget(t: AgentsTarget): void { pending = t; }
/** Read without clearing (the Agents view picks the tab; the tab clears it with `consumeAgentsTarget`). */
export function peekAgentsTarget(): AgentsTarget | null { return pending; }
export function consumeAgentsTarget(section: AgentsTarget["section"]): AgentsTarget | null {
  if (pending?.section !== section) return null;
  const t = pending;
  pending = null;
  return t;
}
