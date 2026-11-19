/**
 * Renderer-side deck access. On desktop every call goes to the main process, which
 * owns the files (electron/deck-store.ts). Without the native bridge (browser dev,
 * tests) the same contract is served from localStorage so the Agents section is
 * still usable and testable — the format and the validation are identical.
 */
import { desktop } from "./desktop";
import { isSafeBuildId, parseBuild, type AgentBuild } from "./deck";

export interface DeckListing { builds: AgentBuild[]; skipped: Array<{ file: string; reason: string }> }

const KEY = "memex.deck.v1";

function readLocal(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
function writeLocal(map: Record<string, unknown>): void {
  try { localStorage.setItem(KEY, JSON.stringify(map)); } catch { /* storage unavailable */ }
}

export async function listDeck(): Promise<DeckListing> {
  const bridge = desktop();
  if (bridge?.deck) return bridge.deck.list();
  const builds: AgentBuild[] = [];
  const skipped: DeckListing["skipped"] = [];
  for (const [id, raw] of Object.entries(readLocal())) {
    const parsed = parseBuild(raw);
    if (parsed.ok && parsed.build.id === id) builds.push(parsed.build);
    else skipped.push({ file: id, reason: parsed.ok ? "id does not match its key" : parsed.issues.map(i => `${i.path}: ${i.message}`).join("; ") });
  }
  builds.sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
  return { builds, skipped };
}

export async function saveBuild(build: AgentBuild): Promise<AgentBuild> {
  const bridge = desktop();
  if (bridge?.deck) return bridge.deck.save(build);
  const parsed = parseBuild(build);
  if (!parsed.ok) throw new Error(`Build not saved — ${parsed.issues.map(i => `${i.path}: ${i.message}`).join("; ")}`);
  writeLocal({ ...readLocal(), [parsed.build.id]: parsed.build });
  return parsed.build;
}

export async function removeBuild(id: string): Promise<boolean> {
  const bridge = desktop();
  if (bridge?.deck) return bridge.deck.remove(id);
  if (!isSafeBuildId(id)) throw new Error(`Refusing build id ${JSON.stringify(id)}`);
  const map = readLocal();
  if (!(id in map)) return false;
  delete map[id];
  writeLocal(map);
  return true;
}
