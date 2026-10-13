/**
 * Deck storage (MEMEX_DECK_PLAN.md C1): one JSON file per build in `userData/deck/`.
 *
 * The file is the artifact, so nothing here rewrites what a file says beyond the
 * build the caller saved. A file that does not parse or validate is reported as
 * skipped, with its reason, and left exactly where it is: a deck listing must never
 * be the thing that destroys a hand-edited build.
 *
 * Electron-free: the filesystem is injected so the rules are testable as written.
 */
import { isSafeBuildId, parseBuild, type AgentBuild, type BuildIssue } from "../src/lib/deck-format";

export interface DeckFs {
  mkdir(dir: string): void;
  readdir(dir: string): string[];
  readFile(path: string): string;
  writeFile(path: string, data: string): void;
  rename(from: string, to: string): void;
  unlink(path: string): void;
  exists(path: string): boolean;
}

export interface SkippedBuild { file: string; reason: string }
export interface DeckListing { builds: AgentBuild[]; skipped: SkippedBuild[] }

const describe = (issues: BuildIssue[]) => issues.map(i => `${i.path}: ${i.message}`).join("; ");

export class DeckStore {
  constructor(private readonly dir: string, private readonly fs: DeckFs, private readonly join: (...p: string[]) => string) {}

  private pathFor(id: string): string {
    if (!isSafeBuildId(id)) throw new Error(`Refusing build id ${JSON.stringify(id)}: it could address a path outside the deck`);
    return this.join(this.dir, `${id}.json`);
  }

  list(): DeckListing {
    if (!this.fs.exists(this.dir)) return { builds: [], skipped: [] };
    const builds: AgentBuild[] = [];
    const skipped: SkippedBuild[] = [];
    for (const file of this.fs.readdir(this.dir).filter(f => f.endsWith(".json")).sort()) {
      try {
        const text = this.fs.readFile(this.join(this.dir, file));
        const parsed = parseBuild(JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text));
        if (!parsed.ok) { skipped.push({ file, reason: describe(parsed.issues) }); continue; }
        // The file name is the id's address; a file that claims another id would be
        // saved over a different one, so it is refused rather than trusted.
        if (`${parsed.build.id}.json` !== file) { skipped.push({ file, reason: `id "${parsed.build.id}" does not match the file name` }); continue; }
        builds.push(parsed.build);
      } catch (e) {
        skipped.push({ file, reason: e instanceof Error ? e.message : String(e) });
      }
    }
    builds.sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
    return { builds, skipped };
  }

  /** Validate, then write via a temp file so an interrupted save cannot truncate a build. */
  save(build: unknown): AgentBuild {
    const parsed = parseBuild(build);
    if (!parsed.ok) throw new Error(`Build not saved — ${describe(parsed.issues)}`);
    const target = this.pathFor(parsed.build.id);
    this.fs.mkdir(this.dir);
    const temp = `${target}.tmp`;
    this.fs.writeFile(temp, JSON.stringify(parsed.build, null, 2));
    this.fs.rename(temp, target);
    return parsed.build;
  }

  remove(id: string): boolean {
    const target = this.pathFor(id);
    if (!this.fs.exists(target)) return false;
    this.fs.unlink(target);
    return true;
  }
}
