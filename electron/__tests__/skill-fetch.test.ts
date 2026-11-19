import { describe, expect, it } from "vitest";
import { fetchSkillFiles, isSafeRelativePath, listRepoSkills, LIMITS, type FetchLike } from "../skill-fetch";
import { installSkill, type InstallFs } from "../skill-install";

const SHA = "a".repeat(40);

/** A fake GitHub: `tree` is the repo's blobs; `raw` maps path -> text. */
function github(tree: Array<{ path: string; size?: number }>, raw: Record<string, string> = {}, opts: { status?: number; truncated?: boolean } = {}) {
  const calls: string[] = [];
  const fetchFn: FetchLike = async (url) => {
    calls.push(url);
    const res = (status: number, body: unknown, text = "") => ({
      ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => text,
    });
    if (opts.status) return res(opts.status, {});
    if (url.endsWith("/commits/HEAD")) return res(200, { sha: SHA });
    if (url.includes("/git/trees/")) return res(200, { tree: tree.map(t => ({ type: "blob", size: 100, ...t })), truncated: opts.truncated });
    const path = decodeURIComponent(url.split(`/${SHA}/`)[1]!);
    return path in raw ? res(200, {}, raw[path]) : res(404, {});
  };
  return { fetchFn, calls };
}

describe("listRepoSkills", () => {
  it("names every folder holding a SKILL.md and pins the commit", async () => {
    const { fetchFn } = github([{ path: "skills/pdf/SKILL.md" }, { path: "skills/pdf/run.py" }, { path: "skills/docx/SKILL.md" }, { path: "README.md" }]);
    const r = await listRepoSkills("anthropics/skills", fetchFn);
    expect(r).toMatchObject({ ok: true, sha: SHA });
    if (r.ok) expect(r.skills.map(s => [s.dir, s.name, s.fileCount])).toEqual([["skills/docx", "docx", 1], ["skills/pdf", "pdf", 2]]);
  });

  it("a repo with no SKILL.md lists nothing instead of inventing a skill", async () => {
    const { fetchFn } = github([{ path: "README.md" }]);
    const r = await listRepoSkills("o/r", fetchFn);
    expect(r.ok && r.skills).toEqual([]);
  });

  it("names the root skill after the repo", async () => {
    const { fetchFn } = github([{ path: "SKILL.md" }]);
    const r = await listRepoSkills("o/my-skill", fetchFn);
    expect(r.ok && r.skills[0]).toMatchObject({ dir: "", name: "my-skill" });
  });

  it("refuses a malformed repo id before any request", async () => {
    const { fetchFn, calls } = github([]);
    expect(await listRepoSkills("not a repo", fetchFn)).toMatchObject({ ok: false });
    expect(await listRepoSkills("a/b/../c", fetchFn)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("says why GitHub refused", async () => {
    expect(await listRepoSkills("o/r", github([], {}, { status: 404 }).fetchFn)).toMatchObject({ ok: false, reason: expect.stringContaining("not found") });
    expect(await listRepoSkills("o/r", github([], {}, { status: 403 }).fetchFn)).toMatchObject({ ok: false, reason: expect.stringContaining("rate limit") });
  });
});

describe("fetchSkillFiles", () => {
  it("downloads only the chosen folder, with paths relative to it", async () => {
    const { fetchFn, calls } = github(
      [{ path: "skills/pdf/SKILL.md" }, { path: "skills/pdf/scripts/run.py" }, { path: "skills/docx/SKILL.md" }],
      { "skills/pdf/SKILL.md": "# pdf", "skills/pdf/scripts/run.py": "print(1)", "skills/docx/SKILL.md": "# docx" },
    );
    const r = await fetchSkillFiles("o/r", SHA, "skills/pdf", fetchFn);
    expect(r.ok && r.files.map(f => f.path)).toEqual(["SKILL.md", "scripts/run.py"]);
    expect(calls.some(u => u.includes("docx"))).toBe(false); // the other skill was never fetched
  });

  it("leaves a nested skill's files out of its parent", async () => {
    const { fetchFn } = github(
      [{ path: "SKILL.md" }, { path: "notes.md" }, { path: "inner/SKILL.md" }, { path: "inner/x.md" }],
      { "SKILL.md": "root", "notes.md": "n" },
    );
    const r = await fetchSkillFiles("o/r", SHA, "", fetchFn);
    expect(r.ok && r.files.map(f => f.path)).toEqual(["SKILL.md", "notes.md"]);
  });

  it("skips binaries and oversized files, and says so", async () => {
    const { fetchFn } = github(
      [{ path: "SKILL.md" }, { path: "logo.png" }, { path: "big.md", size: LIMITS.maxFileBytes + 1 }],
      { "SKILL.md": "ok" },
    );
    const r = await fetchSkillFiles("o/r", SHA, "", fetchFn);
    expect(r.ok && r.skipped.sort()).toEqual(["big.md (over 256 KB)", "logo.png (binary)"]);
  });

  it("installs nothing when a file cannot be downloaded", async () => {
    const { fetchFn } = github([{ path: "SKILL.md" }, { path: "a.md" }], { "SKILL.md": "x" });
    expect(await fetchSkillFiles("o/r", SHA, "", fetchFn)).toMatchObject({ ok: false, reason: expect.stringContaining("nothing was installed") });
  });

  it("requires a pinned commit and a safe folder", async () => {
    const { fetchFn } = github([{ path: "SKILL.md" }]);
    expect(await fetchSkillFiles("o/r", "HEAD", "", fetchFn)).toMatchObject({ ok: false });
    expect(await fetchSkillFiles("o/r", SHA, "../x", fetchFn)).toMatchObject({ ok: false });
    expect(await fetchSkillFiles("o/r", SHA, "nope", fetchFn)).toMatchObject({ ok: false, reason: expect.stringContaining("No SKILL.md") });
  });
});

describe("isSafeRelativePath", () => {
  it("rejects anything that could leave a folder", () => {
    for (const bad of ["", "/etc/passwd", "../x", "a/../b", "a\\b", "C:/x", "a//b", "./a"]) expect(isSafeRelativePath(bad)).toBe(false);
    expect(isSafeRelativePath("scripts/run.py")).toBe(true);
  });
});

function memoryFs() {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const fs: InstallFs = { mkdirp: d => { dirs.add(d); }, writeFile: (p, d) => { files.set(p, d); }, exists: p => dirs.has(p) };
  return { files, dirs, fs };
}
const join = (...p: string[]) => p.join("/");

describe("installSkill", () => {
  const source = { repo: "o/r", sha: SHA, dir: "skills/pdf" };

  it("asks once for the folder, writes every file inside it, and records where it came from", async () => {
    const m = memoryFs();
    const asked: string[] = [];
    const r = await installSkill(
      { skillsRoot: "/h/.agents/skills", slug: "o-r--pdf", files: [{ path: "SKILL.md", content: "# pdf" }, { path: "scripts/run.py", content: "x" }], source, now: new Date("2026-10-06T00:00:00Z") },
      { fs: m.fs, join, allow: async d => { asked.push(d); return true; } },
    );
    expect(r).toMatchObject({ ok: true, replaced: false });
    expect(asked).toEqual(["/h/.agents/skills/o-r--pdf"]); // one prompt for the whole skill
    expect([...m.files.keys()].sort()).toEqual([
      "/h/.agents/skills/o-r--pdf/.memex-source.json", "/h/.agents/skills/o-r--pdf/SKILL.md", "/h/.agents/skills/o-r--pdf/scripts/run.py",
    ]);
    expect(JSON.parse(m.files.get("/h/.agents/skills/o-r--pdf/.memex-source.json")!)).toMatchObject({ repo: "o/r", commit: SHA, path: "skills/pdf" });
  });

  it("writes nothing when permission is denied", async () => {
    const m = memoryFs();
    const r = await installSkill({ skillsRoot: "/r", slug: "s", files: [{ path: "SKILL.md", content: "x" }], source }, { fs: m.fs, join, allow: async () => false });
    expect(r).toEqual({ ok: false, reason: "Permission denied" });
    expect(m.files.size).toBe(0);
  });

  it("refuses an escaping path before writing anything, even the safe files", async () => {
    const m = memoryFs();
    const r = await installSkill(
      { skillsRoot: "/r", slug: "s", files: [{ path: "SKILL.md", content: "x" }, { path: "../../evil.sh", content: "y" }], source },
      { fs: m.fs, join, allow: async () => true },
    );
    expect(r).toMatchObject({ ok: false });
    expect(m.files.size).toBe(0);
  });

  it("refuses an unsafe folder name and a skill with no SKILL.md", async () => {
    const m = memoryFs();
    const deps = { fs: m.fs, join, allow: async () => true };
    expect(await installSkill({ skillsRoot: "/r", slug: "../x", files: [{ path: "SKILL.md", content: "" }], source }, deps)).toMatchObject({ ok: false });
    expect(await installSkill({ skillsRoot: "/r", slug: "ok", files: [{ path: "a.md", content: "" }], source }, deps)).toMatchObject({ ok: false });
  });
});
