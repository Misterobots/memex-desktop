import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { summarize, type GitSummary } from "./git-summary-pure";

const execFileAsync = promisify(execFile);

export const gitSummary = (repoPath: string): Promise<GitSummary> =>
  summarize(async (args) => (await execFileAsync("git", ["-C", repoPath, ...args], {
    windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024,
  })).stdout);
