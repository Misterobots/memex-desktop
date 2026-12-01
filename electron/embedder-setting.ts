/**
 * Which embedder the runtime uses for routing, as saved in config.json and handed to the harness as MEMEX_EMBEDDER
 * (runtime/agents/embedding_provider.py). Pure: no Electron, no I/O.
 *
 * "gemma" is the bundled EmbeddingGemma 2 and the default. "ollama" names any embedding model an Ollama host serves.
 * Memory is not covered: it stays on EmbeddingGemma 2 because stored vectors cannot be compared across models.
 */
export interface EmbedderSetting {
  provider: "gemma" | "ollama";
  /** Required for "ollama": the model tag, e.g. "nomic-embed-text". */
  model?: string;
}

export const DEFAULT_EMBEDDER: EmbedderSetting = { provider: "gemma" };

// Same rule as the runtime's parser, so a name accepted here is never rejected there.
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

/** A setting from an untrusted source (the renderer, a hand-edited file), or the default when it is not usable. */
export function normalizeEmbedder(value: unknown): EmbedderSetting {
  if (!value || typeof value !== "object") return { ...DEFAULT_EMBEDDER };
  const { provider, model } = value as { provider?: unknown; model?: unknown };
  if (provider === "ollama" && typeof model === "string") {
    const clean = model.trim();
    if (SAFE_MODEL.test(clean) && !clean.includes("..")) return { provider: "ollama", model: clean };
  }
  return { ...DEFAULT_EMBEDDER };
}

/** The MEMEX_EMBEDDER value for a setting; undefined for the default, so the harness default applies. */
export function embedderEnvValue(setting: EmbedderSetting | undefined): string | undefined {
  const normalized = normalizeEmbedder(setting);
  return normalized.provider === "ollama" ? `ollama:${normalized.model}` : undefined;
}
