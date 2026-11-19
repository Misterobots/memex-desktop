import { apiFetch } from "./api-fetch";
import { getMempalace } from "./runtime-urls";

export interface MemoryHit {
  id: string;
  content: string;
  memoryType?: string;
}

/**
 * Search stored memories. The renderer has no "list everything" endpoint, only the
 * search one the Memory view already uses, so this is a search, not a listing.
 * Resolves to [] when no memory service is configured or it does not answer.
 */
export async function searchMemories(query: string, limit = 5, signal?: AbortSignal): Promise<MemoryHit[]> {
  const q = query.trim();
  const base = getMempalace();
  if (!q || !base) return [];
  try {
    const res = await apiFetch(`${base}/v1/memories/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: q, limit }),
      signal,
    });
    if (!res.ok) return [];
    const data = await res.json();
    const rows: unknown[] = Array.isArray(data) ? data : Array.isArray((data as { results?: unknown[] })?.results) ? (data as { results: unknown[] }).results : [];
    return rows
      .filter((r): r is { id: unknown; content: unknown; memory_type?: unknown } => !!r && typeof r === "object" && typeof (r as { content?: unknown }).content === "string")
      .map((r) => ({ id: String(r.id ?? ""), content: String(r.content), memoryType: typeof r.memory_type === "string" ? r.memory_type : undefined }));
  } catch {
    return [];
  }
}

// A palette pick has to survive the Memory view not being mounted yet.
let pendingMemoryQuery: string | null = null;
export function requestMemoryQuery(query: string): void { pendingMemoryQuery = query; }
export function consumePendingMemoryQuery(): string | null {
  const q = pendingMemoryQuery;
  pendingMemoryQuery = null;
  return q;
}
