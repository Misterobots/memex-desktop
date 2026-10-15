import { useCallback, useEffect, useState } from "react";
import { desktop } from "./desktop";
import type { EngineModel } from "./buildsheet";
import { UNKNOWN_ENV, type AcquiredEnv } from "./acquired";

/** Fired after something is installed or routed, so open builders re-read the machine. */
export const ACQUIRED_CHANGED_EVENT = "memex:acquired-changed";

async function readEnv(): Promise<AcquiredEnv> {
  const bridge = desktop();
  if (!bridge) return UNKNOWN_ENV;
  let engineModels: EngineModel[] | null = null;
  let skillSlugs: Set<string> | null = null;
  try {
    const rows: EngineModel[] = [];
    for (const d of await bridge.engines.list()) {
      for (const m of await bridge.engines.models(d.id)) rows.push({ engine: d.id, model: m.model });
    }
    engineModels = rows;
  } catch { /* leave null: unknown, not "missing" */ }
  try {
    const dir = `${await bridge.path("home")}/.agents/skills`;
    const slugs = new Set<string>();
    let entries: Array<{ name: string; isDir: boolean }> = [];
    try { entries = await bridge.fs.readDir(dir); } catch { /* no skills folder yet: genuinely none installed */ }
    for (const e of entries) {
      if (!e.isDir) continue;
      try {
        const inner = await bridge.fs.readDir(`${dir}/${e.name}`);
        if (inner.some(f => !f.isDir && f.name === "SKILL.md")) slugs.add(e.name);
      } catch { /* unreadable folder is not an installed skill */ }
    }
    skillSlugs = slugs;
  } catch { /* home path unreadable: unknown */ }
  return { engineModels, skillSlugs };
}

/** What this machine has, read once, again on window focus, and when an apply finishes. */
export function useAcquired(): { env: AcquiredEnv; refresh: () => void } {
  const [env, setEnv] = useState<AcquiredEnv>(UNKNOWN_ENV);
  const refresh = useCallback(() => { void readEnv().then(setEnv); }, []);
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(ACQUIRED_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener(ACQUIRED_CHANGED_EVENT, refresh);
    };
  }, [refresh]);
  return { env, refresh };
}
