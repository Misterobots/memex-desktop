#!/usr/bin/env node
/**
 * Docs freshness check (plan K4). Each spec doc under docs/specs carries, right under its title:
 *
 *   > Last validated against code: `<commit>` (YYYY-MM-DD)
 *   > Last validated against code: not yet
 *
 * The check finds the repository files a doc refers to (backticked paths and Markdown links that exist) and warns
 * when any of them changed after the doc's validated commit, or when the doc was never validated. It warns and exits
 * 0; `--strict` exits 1 when there is anything to warn about. Re-validate by reading the doc against the code and
 * updating the header.
 *
 *   node scripts/docs-freshness.mjs [--strict] [docs...]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HEADER = /^>\s*Last validated against code:\s*(?:`([0-9a-f]{7,40})`\s*\((\d{4}-\d{2}-\d{2})\)|(not yet))\s*$/m;

export function parseHeader(text) {
  const m = HEADER.exec(text);
  if (!m) return null;
  return m[3] ? { sha: null, date: null } : { sha: m[1], date: m[2] };
}

/** Repository-relative paths a doc refers to that exist (files or folders). */
export function referencedPaths(text, docPath, repoRoot, exists = existsSync) {
  const found = new Set();
  const add = (p) => {
    const clean = p.replace(/[#?].*$/, "").replace(/:\d+(-\d+)?$/, "").replace(/[),.;]+$/, "");
    if (!clean || /^(https?:|mailto:)/.test(clean) || clean.includes("*") || clean.includes("<")) return;
    for (const base of [repoRoot, dirname(docPath)]) {
      const abs = resolve(base, clean);
      const rel = relative(repoRoot, abs).split("\\").join("/");
      if (!rel.startsWith("..") && rel && exists(abs)) { found.add(rel); return; }
    }
  };
  for (const m of text.matchAll(/`([^`\s]+\/[^`\s]*|[^`\s]+\.(?:py|ts|tsx|js|mjs|md|json|yaml|yml|ps1))`/g)) add(m[1]);
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) add(m[1]);
  return [...found].sort();
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/** Warnings for one doc. `changedSince(sha, paths)` returns the paths changed after `sha`. */
export function checkDoc(docPath, text, repoRoot, { changedSince, exists = existsSync } = {}) {
  const name = relative(repoRoot, docPath).split("\\").join("/");
  const header = parseHeader(text);
  if (!header) return [`${name}: no "Last validated against code" header`];
  if (!header.sha) return [`${name}: never validated against the code`];
  const paths = referencedPaths(text, docPath, repoRoot, exists);
  if (!paths.length) return [];
  let changed;
  try { changed = changedSince(header.sha, paths); }
  catch { return [`${name}: validated commit ${header.sha} isn't in this repository's history`]; }
  return changed.length
    ? [`${name}: validated at ${header.sha} (${header.date}); since then these files it refers to changed: ${changed.join(", ")}`]
    : [];
}

export function gitChangedSince(repoRoot) {
  return (sha, paths) => {
    git(["cat-file", "-e", `${sha}^{commit}`], repoRoot);
    const out = git(["diff", "--name-only", `${sha}..HEAD`, "--", ...paths], repoRoot);
    return out ? out.split(/\r?\n/).filter(Boolean) : [];
  };
}

export function specDocs(repoRoot) {
  const dir = join(repoRoot, "docs", "specs");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => join(dir, f)).filter((p) => statSync(p).isFile()) : [];
}

function main(argv) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const strict = argv.includes("--strict");
  const docs = argv.filter((a) => !a.startsWith("--")).map((p) => normalize(resolve(p)));
  const warnings = (docs.length ? docs : specDocs(repoRoot)).flatMap((d) =>
    checkDoc(d, readFileSync(d, "utf8"), repoRoot, { changedSince: gitChangedSince(repoRoot) }));
  for (const w of warnings) process.stderr.write(`warning: ${w}\n`);
  if (!warnings.length) process.stdout.write("Spec docs are up to date with the code they refer to.\n");
  process.exitCode = strict && warnings.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
