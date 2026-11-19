/**
 * Writing a fetched skill to disk (Loadout Apply).
 *
 * One permission question per skill folder, not one per file: the caller's `allow`
 * (the workspace firewall's mkdir check) is asked once for the folder, and every file
 * is then confined to it. A file path that would leave the folder aborts the whole
 * install before anything is written. Electron-free; the filesystem is injected.
 */
import { isSafeRelativePath, type SkillFileOut } from "./skill-fetch";

export interface InstallFs {
  mkdirp(dir: string): void;
  writeFile(path: string, data: string): void;
  exists(path: string): boolean;
}

export interface InstallSource { repo: string; sha: string; dir: string }
export type InstallResult =
  | { ok: true; written: string[]; replaced: boolean }
  | { ok: false; reason: string };

const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,100}$/;

export async function installSkill(
  opts: { skillsRoot: string; slug: string; files: SkillFileOut[]; source: InstallSource; now?: Date },
  deps: { fs: InstallFs; join: (...p: string[]) => string; allow: (dir: string) => Promise<boolean> },
): Promise<InstallResult> {
  const { skillsRoot, slug, files, source } = opts;
  if (!SAFE_SLUG.test(slug)) return { ok: false, reason: `Refusing skill folder name "${slug}".` };
  if (!files.some(f => f.path === "SKILL.md")) return { ok: false, reason: "A skill needs a SKILL.md at its top level." };
  for (const f of files) if (!isSafeRelativePath(f.path)) return { ok: false, reason: `Refusing file path "${f.path}": it would leave the skill folder.` };

  const dir = deps.join(skillsRoot, slug);
  if (!await deps.allow(dir)) return { ok: false, reason: "Permission denied" };
  const replaced = deps.fs.exists(dir);
  deps.fs.mkdirp(dir);
  const written: string[] = [];
  for (const f of files) {
    const parts = f.path.split("/");
    deps.fs.mkdirp(deps.join(dir, ...parts.slice(0, -1)));
    deps.fs.writeFile(deps.join(dir, ...parts), f.content);
    written.push(f.path);
  }
  // Provenance: which repo and exact commit this folder came from, so it can be
  // refreshed or removed deliberately instead of being mystery files.
  deps.fs.writeFile(deps.join(dir, ".memex-source.json"), JSON.stringify({
    repo: source.repo, commit: source.sha, path: source.dir || ".", fetchedAt: (opts.now ?? new Date()).toISOString(), files: written,
  }, null, 2));
  return { ok: true, written, replaced };
}
