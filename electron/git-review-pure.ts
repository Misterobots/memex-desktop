export type ChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict" | "other";
export interface GitChange { path: string; status: ChangeStatus; }

export const MAX_DIFF_BYTES = 200_000;

const statusOf = (xy: string): ChangeStatus => {
  if (xy === "??") return "untracked";
  if (xy.includes("U") || xy === "AA" || xy === "DD") return "conflict";
  if (xy.includes("R") || xy.includes("C")) return "renamed";
  if (xy.includes("A")) return "added";
  if (xy.includes("D")) return "deleted";
  if (xy.includes("M") || xy.includes("T")) return "modified";
  return "other";
};

/** Parses `git status --porcelain=v1 -z`. A rename carries its old path as a second field, which is skipped. */
export function parseChanges(output: string): GitChange[] {
  const fields = output.split("\0");
  const changes: GitChange[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field.length < 4) continue;
    const xy = field.slice(0, 2);
    changes.push({ path: field.slice(3), status: statusOf(xy) });
    if (xy.includes("R") || xy.includes("C")) i += 1;
  }
  return changes;
}

/** A path from the renderer must stay inside the repository: relative, no `..`, no drive or leading dash. */
export function safeRelativePath(path: unknown): string | null {
  if (typeof path !== "string" || !path || path.length > 1000 || path.includes("\0")) return null;
  const normalized = path.replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.startsWith("-") || /^[a-zA-Z]:/.test(normalized)) return null;
  if (normalized.split("/").some((part) => part === ".." )) return null;
  return normalized;
}

export function clipDiff(text: string): { diff: string; truncated: boolean } {
  return text.length > MAX_DIFF_BYTES ? { diff: text.slice(0, MAX_DIFF_BYTES), truncated: true } : { diff: text, truncated: false };
}
