/**
 * Plan K2: `.agents/skills` is the canonical skills folder; `.claude/skills` is a mirror for Claude Code.
 * This fails when the mirror drifts (a file added, removed or changed on one side only). Line endings are ignored.
 * To fix: edit `.agents/skills`, then copy it over `.claude/skills`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..", "..");
const CANON = join(ROOT, ".agents", "skills");
const MIRROR = join(ROOT, ".claude", "skills");

export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split("\\").join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

const text = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("skill mirror (K2)", () => {
  it(".claude/skills matches .agents/skills file for file", () => {
    expect(existsSync(CANON), ".agents/skills is missing").toBe(true);
    const canon = listFiles(CANON);
    const mirror = listFiles(MIRROR);
    const onlyCanon = canon.filter((f) => !mirror.includes(f));
    const onlyMirror = mirror.filter((f) => !canon.includes(f));
    const changed = canon.filter((f) => mirror.includes(f) && text(join(CANON, f)) !== text(join(MIRROR, f)));
    expect({ onlyInAgents: onlyCanon, onlyInClaude: onlyMirror, differ: changed },
      "Edit .agents/skills (the canonical copy), then copy it over .claude/skills").toEqual({ onlyInAgents: [], onlyInClaude: [], differ: [] });
  });
});
