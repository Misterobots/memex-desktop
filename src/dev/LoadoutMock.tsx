/**
 * DEV ONLY — a scenario gallery for the Loadout builder. Open `/?mock=loadout` on the
 * dev server. It renders the REAL LoadoutView and Apply card against a fake bridge, so
 * every acquired / not acquired / missing / manual / unknown state, and every outcome
 * of Fetch & install and Pull, can be seen without a GitHub account, an Ollama install
 * or the Electron shell. Nothing here touches the network or the disk.
 *
 * It is imported dynamically from main.tsx behind `import.meta.env.DEV`, so it is not
 * part of a production build.
 */
import { useMemo, useState } from "react";
import { LoadoutView } from "../components/views/LoadoutView";
import { loadCatalog } from "../lib/catalog";
import { buildFromLoadout, createBuild, loadoutFromBuild, type AgentBuild } from "../lib/deck";
import { equip, equipBelt } from "../lib/loadout";
import { skillSlug } from "../lib/buildsheet";

type Env = "normal" | "empty" | "unreadable";
type Github = "single" | "bundle" | "none" | "gone" | "ratelimit" | "denied";
type Pull = "ok" | "fail";
type Skill2 = "gone" | "never";

const SHA = "9f3c2a17d0b84e5aa61c0d2f7b9e4c8a1d5e6f70";

const OPTIONS = {
  env: [
    ["normal", "Normal — one model and one skill installed"],
    ["empty", "Nothing installed"],
    ["unreadable", "Cannot read the machine (shows 'unknown')"],
  ],
  github: [
    ["single", "Repo holds one skill"],
    ["bundle", "Repo bundles several skills"],
    ["none", "Repo has no SKILL.md"],
    ["gone", "Repo not found (moved or deleted)"],
    ["ratelimit", "GitHub rate limit"],
    ["denied", "Permission denied on install"],
  ],
  pull: [["ok", "Pull succeeds"], ["fail", "Pull fails"]],
  skill2: [["gone", "was installed, folder is gone (Needs attention)"], ["never", "never fetched (Fetch & install enabled)"]],
} as const;

function seed(skill2: Skill2) {
  const catalog = loadCatalog().catalog!;
  const at = "2026-10-01T09:00:00Z";
  const model = (i: number, plane = "weapon") => catalog.items[plane]![i]!;
  const skill = (i: number, plane = "chest") => catalog.items[plane]![i]!;

  let state = loadoutFromBuild(catalog, createBuild(catalog, "Mock agent", 1, "mock-agent")).state;
  state = equip(state, "weapon", model(0).id); //   model, served            → ready
  state = equipBelt(state, 0, model(1, "belt").id); // model, never fetched   → not acquired
  state = equipBelt(state, 1, model(2, "belt").id); // model, was acquired    → missing
  state = equip(state, "chest", skill(0).id); //     skill, installed         → ready
  state = equip(state, "ring1", skill(1, "ring1").id); // skill, was acquired → missing
  state = equip(state, "gloves", catalog.items.gloves![0]!.id); // tool        → manual
  state = equip(state, "amulet", catalog.items.amulet![0]!.id); // plugin      → manual

  const base = createBuild(catalog, "Mock agent", 1, "mock-agent");
  const build: AgentBuild = {
    ...buildFromLoadout(catalog, { ...base, seat: "coder", intent: "Shows every state the builder can be in" }, state),
    acquired: {
      [model(2, "belt").id]: { kind: "model", engine: "ollama", model: "retired-tag:7b", at },
      [model(3).id]: { kind: "model", engine: "ollama", model: "also-gone:13b", at }, // a weapon-plane item, shown when browsing
      ...(skill2 === "gone"
        ? { [skill(1, "ring1").id]: { kind: "skill" as const, repo: "old-owner/moved-skill", sha: SHA, dir: "skills/review", folder: skillSlug(skill(1, "ring1").id), at } }
        : {}),
      [skill(2).id]: { kind: "skill", repo: "old-owner/old-bundle", sha: SHA, dir: "", folder: skillSlug(skill(2).id), at }, // a chest-plane item
    },
  };
  return { catalog, build, servedTag: `${model(0).id}:latest`, installedFolder: skillSlug(skill(0).id) };
}

function installBridge(env: Env, github: Github, pull: Pull, seeded: ReturnType<typeof seed>) {
  const served = env === "normal" ? [seeded.servedTag] : [];
  const installed = env === "normal" ? [seeded.installedFolder] : [];
  const unreadable = env === "unreadable";
  const table = { runStyle: "multi", engines: { ollama: { kind: "ollama", baseUrl: "http://127.0.0.1:11434" } }, routing: {} };
  const wait = (ms = 700) => new Promise(r => setTimeout(r, ms));

  const listing = (repo: string) => {
    if (github === "gone") return { ok: false, reason: "Repository not found (or private)." };
    if (github === "ratelimit") return { ok: false, reason: `GitHub rate limit reached. Try again after ${new Date(Date.now() + 25 * 60_000).toLocaleTimeString()}.` };
    if (github === "none") return { ok: true, repo, sha: SHA, truncated: false, skills: [] };
    if (github === "bundle") {
      return { ok: true, repo, sha: SHA, truncated: false, skills: [
        { dir: "skills/pdf", name: "pdf", fileCount: 4 }, { dir: "skills/docx", name: "docx", fileCount: 3 },
        { dir: "skills/review", name: "review", fileCount: 2 }, { dir: "skills/deploy", name: "deploy", fileCount: 6 },
      ] };
    }
    return { ok: true, repo, sha: SHA, truncated: false, skills: [{ dir: "", name: "the-skill", fileCount: 3 }] };
  };

  window.memex = {
    isDesktop: true,
    routing: {
      get: async () => ({ routing: table, errors: [] }),
      validate: async () => [],
      set: async (next: unknown) => ({ ok: true, routing: next, issues: [] }),
      runMap: async () => ({}),
    },
    engines: {
      list: async () => { if (unreadable) throw new Error("engine registry unavailable"); return [{ id: "ollama", kind: "ollama", baseUrl: "http://127.0.0.1:11434" }]; },
      models: async () => served.map(model => ({ engineId: "ollama", engineKind: "ollama", engineLabel: "ollama", model })),
    },
    fs: {
      readDir: async (path: string) => path.endsWith("/.agents/skills")
        ? installed.map(name => ({ name, path: `${path}/${name}`, isDir: true }))
        : [{ name: "SKILL.md", path: `${path}/SKILL.md`, isDir: false }],
    },
    path: async () => { if (unreadable) throw new Error("home path unavailable"); return "C:/Users/you"; },
    skillRepo: {
      list: async (repo: string) => { await wait(); return listing(repo); },
      fetch: async (repo: string, sha: string, dir: string) => {
        await wait();
        return { ok: true, repo, sha, dir, skipped: dir.includes("deploy") ? ["assets/logo.png (binary)"] : [], files: [{ path: "SKILL.md", content: "# skill" }, { path: "notes.md", content: "notes" }] };
      },
      install: async (p: { slug: string; files: Array<{ path: string }> }) => {
        await wait(400);
        if (github === "denied") return { ok: false, reason: "Permission denied" };
        installed.push(p.slug);
        return { ok: true, written: p.files.map(f => f.path), replaced: false };
      },
    },
    localLlm: {
      pullModel: async (_url: string, model: string) => {
        await wait(1200);
        if (pull === "fail") return { ok: false, error: `pull model manifest: file does not exist (${model})` };
        served.push(model.includes(":") ? model : `${model}:latest`);
        return { ok: true };
      },
    },
  } as never;
}

function Group<T extends string>({ title, value, options, onChange }: { title: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (v: T) => void }) {
  return (
    <label className="flex min-w-[220px] flex-col gap-0.5">
      <span className="text-[9px] uppercase tracking-widest text-faint">{title}</span>
      <select
        value={value}
        onChange={e => onChange(e.target.value as T)}
        className="rounded border border-border/60 bg-canvas px-1.5 py-1 text-[11px] text-text focus:border-accent focus:outline-none"
      >
        {options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  );
}

export function LoadoutMock() {
  const [env, setEnv] = useState<Env>("normal");
  const [github, setGithub] = useState<Github>("single");
  const [pull, setPull] = useState<Pull>("ok");
  const [skill2, setSkill2] = useState<Skill2>("gone");
  const [run, setRun] = useState(0);
  const seeded = useMemo(() => seed(skill2), [run, skill2]);
  const [build, setBuild] = useState<AgentBuild>(seeded.build);

  // Installing the fake bridge must happen before the builder mounts and reads it, so
  // it is done during render, keyed to the scenario; the builder is remounted with it.
  const key = `${env}|${github}|${pull}|${skill2}|${run}`;
  useMemo(() => installBridge(env, github, pull, seeded), [key]);

  const reset = (patch: () => void) => { patch(); setBuild(seeded.build); setRun(r => r + 1); };

  return (
    <div className="flex h-full flex-col bg-canvas text-text">
      <div className="shrink-0 border-b border-yellow/40 bg-yellow/5 px-4 py-2">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="text-[10px] leading-snug text-yellow">
            MOCK DATA<br />nothing is downloaded<br />or written
          </div>
          <Group title="The machine" value={env} options={OPTIONS.env} onChange={v => reset(() => setEnv(v))} />
          <Group title="Fetch & install result" value={github} options={OPTIONS.github} onChange={v => reset(() => setGithub(v))} />
          <Group title="Pull result" value={pull} options={OPTIONS.pull} onChange={v => reset(() => setPull(v))} />
          <Group title="Core Skill 2 is" value={skill2} options={OPTIONS.skill2} onChange={v => reset(() => setSkill2(v))} />
          <button onClick={() => reset(() => {})} className="rounded border border-border/60 px-2 py-1 text-[11px] text-text hover:border-accent/50">Reset</button>
          <div className="min-w-[260px] flex-1 text-[10px] leading-snug text-muted">
            <span className="text-accent">● ready</span> · <span className="text-faint">○ not acquired</span> · <span className="text-yellow">⚠ missing</span> · <span className="text-faint">◇ manual</span>.
            Equipped: Core Model ready · Belt 1 not acquired · Belt 2 missing · Core Skill 1 ready · Core Skill 2 per the switch · a tool and a plugin (manual).
            Browse other planes in the armory; press <b>Fetch &amp; install skills</b> or <b>Pull</b> to run a flow.
          </div>
        </div>
      </div>
      <LoadoutView key={key} build={build} onBuildChange={setBuild} />
    </div>
  );
}
