import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { clipDiff, parseChanges, safeRelativePath, type GitChange } from "./git-review-pure";

const execFileAsync = promisify(execFile);
const options = { windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 };

export async function gitChanges(repoPath: string): Promise<GitChange[]> {
  const { stdout } = await execFileAsync("git", ["-C", repoPath, "status", "--porcelain=v1", "-z", "--untracked-files=all"], options);
  return parseChanges(stdout);
}

/** The diff of one changed file against HEAD; an untracked file is shown as entirely added. Read-only. */
export async function gitFileDiff(repoPath: string, relativePath: unknown, untracked: boolean): Promise<{ diff: string; truncated: boolean }> {
  const rel = safeRelativePath(relativePath);
  if (!rel) throw new Error("That path is not inside the project");
  try {
    const args = untracked
      ? ["-C", repoPath, "diff", "--no-index", "--no-color", "--", process.platform === "win32" ? "NUL" : "/dev/null", rel]
      : ["-C", repoPath, "diff", "HEAD", "--no-color", "--", rel];
    return clipDiff((await execFileAsync("git", args, options)).stdout);
  } catch (error) {
    // `diff --no-index` exits 1 when the files differ, which is the normal case here.
    const stdout = (error as { stdout?: unknown }).stdout;
    if (untracked && typeof stdout === "string" && stdout) return clipDiff(stdout);
    throw new Error("Could not read the diff");
  }
}
