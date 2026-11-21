import { access, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";

/** The VM can report hundreds of GB free while its Windows backing drive is full.
 * Check the actual Docker data location on the host, and fail closed if unknown. */
export async function dockerHostFreeBytes(platform: NodeJS.Platform = process.platform): Promise<number> {
  const candidates: string[] = [];
  if (platform === "win32") {
    const appData = process.env.APPDATA;
    const localData = process.env.LOCALAPPDATA;
    if (appData) {
      for (const filename of ["settings-store.json", "settings.json"]) {
        try {
          const settings = JSON.parse(await readFile(join(appData, "Docker", filename), "utf8"));
          const location = settings.DataFolder ?? settings.dataFolder;
          if (typeof location === "string" && location.trim()) candidates.push(location);
        } catch { /* older Desktop versions use the other settings filename */ }
      }
    }
    if (localData) candidates.push(join(localData, "Docker", "wsl", "disk"), join(localData, "Docker", "wsl", "data"));
  } else if (platform === "linux") candidates.push("/var/lib/docker");
  for (const path of candidates) {
    try {
      await access(path);
      const stats = await statfs(path);
      return stats.bavail * stats.bsize;
    } catch { /* try another known data location */ }
  }
  throw new Error("Cannot verify free space on Docker's backing drive. Shared-model migration was not started.");
}
