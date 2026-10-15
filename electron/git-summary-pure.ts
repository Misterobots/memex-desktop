export interface GitSummary {
  isRepo: boolean;
  /** Current branch, or null while detached. */
  branch: string | null;
  /** Commits ahead of / behind the upstream; null without one. */
  ahead: number | null;
  behind: number | null;
  /** Files with uncommitted changes, untracked included. */
  changed: number;
  lastCommit: { subject: string; when: string } | null;
}

export const NOT_A_REPO: GitSummary = { isRepo: false, branch: null, ahead: null, behind: null, changed: 0, lastCommit: null };

/** Parses `git status --porcelain=v2 --branch`. */
export function parseStatus(output: string): Pick<GitSummary, "branch" | "ahead" | "behind" | "changed"> {
  let branch: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;
  let changed = 0;
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length).trim();
      branch = head === "(detached)" ? null : head;
    } else if (line.startsWith("# branch.ab ")) {
      const match = /\+(\d+) -(\d+)/.exec(line);
      if (match) { ahead = Number(match[1]); behind = Number(match[2]); }
    } else if (!line.startsWith("#")) {
      changed += 1;
    }
  }
  return { branch, ahead, behind, changed };
}

/** Parses `git log -1 --format=%s%x1f%cr`. */
export function parseLastCommit(output: string): GitSummary["lastCommit"] {
  const [subject, when] = output.trim().split("\x1f");
  return subject ? { subject: subject.slice(0, 200), when: when ?? "" } : null;
}

type Run = (args: string[]) => Promise<string>;

/** A short, read-only picture of a repository, for the project card. */
export async function summarize(run: Run): Promise<GitSummary> {
  let status: string;
  try { status = await run(["status", "--porcelain=v2", "--branch"]); } catch { return NOT_A_REPO; }
  let lastCommit: GitSummary["lastCommit"] = null;
  try { lastCommit = parseLastCommit(await run(["log", "-1", "--format=%s%x1f%cr"])); } catch { /* a repo with no commits yet */ }
  return { isRepo: true, ...parseStatus(status), lastCommit };
}

