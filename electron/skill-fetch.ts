/**
 * Fetching real skills from a GitHub repository (Loadout Apply).
 *
 * Two steps on purpose, so nothing is downloaded that the user did not choose:
 *   1. `listRepoSkills`  — one tree read; names every directory that holds a SKILL.md.
 *   2. `fetchSkillFiles` — downloads only the directories the caller picked.
 *
 * Pinned: both steps work from one commit sha, so what was listed is what is fetched
 * and the install can record exactly which commit it came from.
 *
 * Bounded: a skill is text files in a folder. Count, per-file size and total size are
 * capped, binaries are skipped by name, and every path is checked to stay inside the
 * skill folder. Electron-free; the network is injected.
 */

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown>; text(): Promise<string>;
}>;

export const LIMITS = { maxFiles: 60, maxFileBytes: 256 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxListed: 300 } as const;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|tar|7z|exe|dll|so|dylib|bin|wasm|woff2?|ttf|otf|mp[34]|mov|avi|ogg|wav|pyc)$/i;

export interface ListedSkill { /** directory in the repo; "" for the root */ dir: string; name: string; fileCount: number }
export type ListResult =
  | { ok: true; repo: string; sha: string; skills: ListedSkill[]; truncated: boolean }
  | { ok: false; reason: string };

export interface SkillFileOut { path: string; content: string }
export type FetchResult =
  | { ok: true; repo: string; sha: string; dir: string; files: SkillFileOut[]; skipped: string[] }
  | { ok: false; reason: string };

const HEADERS = { Accept: "application/vnd.github+json", "User-Agent": "memex-desktop" };

async function githubJson(fetchFn: FetchLike, url: string): Promise<{ ok: true; data: any } | { ok: false; reason: string }> {
  let res;
  try { res = await fetchFn(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) }); }
  catch (e) { return { ok: false, reason: `Could not reach GitHub: ${e instanceof Error ? e.message : String(e)}` }; }
  if (res.status === 404) return { ok: false, reason: "Repository not found (or private)." };
  if (res.status === 403 || res.status === 429) {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const when = Number.isFinite(reset) && reset > 0 ? ` Try again after ${new Date(reset * 1000).toLocaleTimeString()}.` : "";
    return { ok: false, reason: `GitHub rate limit reached.${when}` };
  }
  if (!res.ok) return { ok: false, reason: `GitHub answered ${res.status}.` };
  try { return { ok: true, data: await res.json() }; } catch { return { ok: false, reason: "GitHub sent a response that could not be read." }; }
}

/** A path inside a skill folder: relative, no `..`, no backslash, no drive or leading slash. */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/.test(path)) return false;
  return path.split("/").every(seg => seg !== ".." && seg !== "." && seg !== "");
}

const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

export async function listRepoSkills(repo: string, fetchFn: FetchLike): Promise<ListResult> {
  if (!REPO.test(repo)) return { ok: false, reason: `"${repo}" is not an owner/name GitHub repository.` };
  const commit = await githubJson(fetchFn, `https://api.github.com/repos/${repo}/commits/HEAD`);
  if (!commit.ok) return commit;
  const sha = commit.data?.sha;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) return { ok: false, reason: "GitHub did not return a commit to pin to." };
  const tree = await githubJson(fetchFn, `https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`);
  if (!tree.ok) return tree;
  const entries: Array<{ path: string; type: string; size?: number }> = Array.isArray(tree.data?.tree) ? tree.data.tree : [];
  const blobs = entries.filter(e => e.type === "blob" && isSafeRelativePath(e.path));
  const skillDirs = blobs.filter(e => e.path === "SKILL.md" || e.path.endsWith("/SKILL.md")).map(e => dirOf(e.path)).sort();
  const skills: ListedSkill[] = skillDirs.slice(0, LIMITS.maxListed).map(dir => ({
    dir,
    name: dir ? dir.slice(dir.lastIndexOf("/") + 1) : repo.slice(repo.indexOf("/") + 1),
    fileCount: filesOf(blobs, dir, skillDirs).length,
  }));
  return { ok: true, repo, sha, skills, truncated: tree.data?.truncated === true || skillDirs.length > LIMITS.maxListed };
}

/** Files that belong to `dir`, leaving out those that belong to a skill nested inside it. */
function filesOf<T extends { path: string }>(blobs: T[], dir: string, allSkillDirs: string[]): T[] {
  const prefix = dir ? `${dir}/` : "";
  const nested = allSkillDirs.filter(d => d !== dir && (dir === "" || d.startsWith(prefix)));
  return blobs.filter(b => {
    if (dir && !b.path.startsWith(prefix)) return false;
    if (b.path.split("/").some(seg => seg === ".git" || seg === "node_modules")) return false;
    return !nested.some(n => b.path === `${n}/SKILL.md` || b.path.startsWith(`${n}/`));
  });
}

export async function fetchSkillFiles(repo: string, sha: string, dir: string, fetchFn: FetchLike): Promise<FetchResult> {
  if (!REPO.test(repo)) return { ok: false, reason: `"${repo}" is not an owner/name GitHub repository.` };
  if (!/^[0-9a-f]{40}$/.test(sha)) return { ok: false, reason: "A commit sha is required so the install is reproducible." };
  if (dir !== "" && !isSafeRelativePath(dir)) return { ok: false, reason: `Refusing skill path "${dir}".` };
  const tree = await githubJson(fetchFn, `https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`);
  if (!tree.ok) return tree;
  const entries: Array<{ path: string; type: string; size?: number }> = Array.isArray(tree.data?.tree) ? tree.data.tree : [];
  const blobs = entries.filter(e => e.type === "blob" && isSafeRelativePath(e.path));
  const allDirs = blobs.filter(e => e.path === "SKILL.md" || e.path.endsWith("/SKILL.md")).map(e => dirOf(e.path));
  if (!allDirs.includes(dir)) return { ok: false, reason: `No SKILL.md in ${dir || "the repository root"} at ${sha.slice(0, 7)}.` };

  const skipped: string[] = [];
  const wanted: Array<{ path: string; size: number }> = [];
  let total = 0;
  // SKILL.md first, so a size limit can never cost the skill its entry point.
  const rank = (p: string) => (p === (dir ? `${dir}/SKILL.md` : "SKILL.md") ? 0 : 1);
  for (const b of filesOf(blobs, dir, allDirs).sort((a, b2) => rank(a.path) - rank(b2.path) || (a.path < b2.path ? -1 : 1))) {
    const rel = dir ? b.path.slice(dir.length + 1) : b.path;
    const size = b.size ?? 0;
    if (BINARY_EXT.test(rel)) { skipped.push(`${rel} (binary)`); continue; }
    if (size > LIMITS.maxFileBytes) { skipped.push(`${rel} (over ${LIMITS.maxFileBytes / 1024} KB)`); continue; }
    if (wanted.length >= LIMITS.maxFiles || total + size > LIMITS.maxTotalBytes) { skipped.push(`${rel} (skill is larger than the install limit)`); continue; }
    total += size;
    wanted.push({ path: b.path, size });
  }
  if (!wanted.some(w => (dir ? w.path === `${dir}/SKILL.md` : w.path === "SKILL.md"))) {
    return { ok: false, reason: "SKILL.md itself is over the size limit, so nothing was installed." };
  }

  const files: SkillFileOut[] = [];
  for (const w of wanted) {
    const rel = dir ? w.path.slice(dir.length + 1) : w.path;
    let res;
    try {
      res = await fetchFn(`https://raw.githubusercontent.com/${repo}/${sha}/${w.path.split("/").map(encodeURIComponent).join("/")}`, { signal: AbortSignal.timeout(20_000) });
    } catch (e) { return { ok: false, reason: `Could not download ${rel}: ${e instanceof Error ? e.message : String(e)}` }; }
    if (!res.ok) return { ok: false, reason: `Could not download ${rel} (${res.status}); nothing was installed.` };
    const content = await res.text();
    if (content.includes("\u0000")) { skipped.push(`${rel} (binary)`); continue; }
    files.push({ path: rel, content });
  }
  return { ok: true, repo, sha, dir, files, skipped };
}
