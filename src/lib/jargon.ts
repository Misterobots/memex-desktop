/** One-sentence plain-language explainers for Memex's own vocabulary. The single source for tooltips and inline help. */
export const JARGON = {
  decomp: "Decomp turns game binaries into readable source code that recompiles to the same program, with AI agents doing the matching work.",
  mempalace: "MemPalace is Memex's long-term memory store; it keeps what you and your agents learn so later chats can recall it.",
  pioneers: "Pioneers are the helper agents Memex starts to work on parts of a task in parallel while you keep chatting.",
  loadout: "A loadout is a saved set of agents, skills and models that you can apply together to set Memex up for a kind of work.",
  gpuLanes: "GPU placements choose one graphics card or both for a model server. They share downloaded models; single-card placements let you assign work to a specific card, while Both GPUs lets Ollama split larger models across the cards.",
} as const;

export type JargonTerm = keyof typeof JARGON;

export function jargonText(term: JargonTerm): string {
  return JARGON[term];
}
