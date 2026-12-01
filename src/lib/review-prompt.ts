export interface ReviewFile {
  path: string;
  status: string;
  diff: string;
  /** The diff was cut short by the reader. */
  truncated?: boolean;
}

/** About 15k tokens of diff: enough for a real review, small enough for local models. */
export const REVIEW_BUDGET_CHARS = 60_000;

const INSTRUCTIONS = [
  "You are reviewing uncommitted changes in a software project. Read the diffs below and report what a careful reviewer would.",
  "Focus on real problems: bugs, broken edge cases, security or data-loss risks, race conditions, missing error handling, and changes that need a test.",
  "For each finding give the file, the part of the change, why it matters, and a suggested fix. Order findings from most to least severe.",
  "Do not pad the review with style nitpicks. If you find nothing significant, say so plainly and mention what you checked.",
  "You are only reading: do not claim to have run the code or the tests.",
].join("\n");

/**
 * The prompt for an AI review of a set of changes. Diffs are included in order until the budget
 * is used; anything left out is named, so the reviewer (and the reader) knows the review is partial.
 */
export function buildReviewPrompt(project: string, files: ReviewFile[], budget = REVIEW_BUDGET_CHARS): { prompt: string; omitted: string[] } {
  let used = 0;
  const included: string[] = [];
  const omitted: string[] = [];
  for (const file of files) {
    const note = file.truncated ? "\n[This diff was cut short]" : "";
    const body = file.status === "untracked" ? `New file, not yet tracked by git:\n${file.diff}` : file.diff;
    const block = `### ${file.path} (${file.status})\n\`\`\`diff\n${body}${note}\n\`\`\``;
    if (used + block.length > budget && included.length > 0) { omitted.push(file.path); continue; }
    if (used + block.length > budget) {
      // A single oversized file still gets reviewed, from its start.
      included.push(block.slice(0, budget) + "\n[This diff was cut short]\n```");
      used = budget;
      continue;
    }
    included.push(block);
    used += block.length;
  }
  const tail = omitted.length ? `\n\nNot included because of length (say that the review is partial): ${omitted.join(", ")}` : "";
  return { prompt: `${INSTRUCTIONS}\n\nProject: ${project}\n\n${included.join("\n\n")}${tail}`, omitted };
}
