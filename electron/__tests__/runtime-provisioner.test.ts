import { describe, expect, it } from "vitest";
import { parseManifest, provisionRuntime, validatePayload, type NativeRuntimeManifest, type ProvisionDeps } from "../runtime-provisioner";

const expected = (text: string | Buffer) => String(text).includes("changed") ? "b".repeat(64) : "a".repeat(64);
const manifest = (complete = true): NativeRuntimeManifest => ({
  schema: 1, complete,
  python: { archive: "python/runtime.tar.gz", sha256: expected("python bytes"), executable: "python/python.exe" },
  requirements: { lock: "requirements.lock", sha256: expected("lock bytes"), wheelhouse: "wheelhouse" },
});

function rig() {
  const files = new Map<string, Buffer>();
  const dirs = new Set<string>(["payload", "payload/wheelhouse"]);
  const deps: ProvisionDeps = {
    exists: (path) => files.has(path) || dirs.has(path),
    read: (path) => files.get(path) ?? (() => { throw new Error(`missing ${path}`); })(),
    sha256: expected,
    write: (path, text) => { files.set(path, Buffer.from(text)); },
    mkdir: (path) => { dirs.add(path); },
    remove: (path) => { for (const key of [...files.keys()]) if (key === path || key.startsWith(`${path}/`)) files.delete(key); for (const key of [...dirs]) if (key === path || key.startsWith(`${path}/`)) dirs.delete(key); },
    extractArchive: async (_archive, target) => { dirs.add(target); files.set(`${target}/python/python.exe`, Buffer.from("python")); },
    run: async () => ({ code: 0, output: "ok" }),
    promote: (staging, destination) => {
      for (const [key, value] of [...files]) if (key.startsWith(`${staging}/`)) { files.delete(key); files.set(destination + key.slice(staging.length), value); }
      dirs.add(destination);
    },
  };
  return { files, dirs, deps };
}

describe("native runtime manifest", () => {
  it("rejects unsafe or incomplete paths before an installer can use them", () => {
    expect(parseManifest(JSON.stringify({ ...manifest(), python: { ...manifest().python, archive: "../escape.zip" } }))).toEqual({ error: "The native runtime manifest is malformed." });
    expect(parseManifest("not json")).toEqual({ error: "The native runtime manifest could not be read." });
  });

  it("refuses the source-control placeholder without changing any user-data path", async () => {
    const r = rig(); const m = manifest(false); r.files.set("manifest.json", Buffer.from(JSON.stringify(m)));
    const result = await provisionRuntime("manifest.json", "payload", "user/runtime", r.deps);
    expect(result.state).toBe("unavailable");
    expect([...r.files.keys()]).not.toContain("user/runtime/python/python.exe");
  });

  it("checks payload hashes, installs offline, marks the completed runtime, and reuses it", async () => {
    const r = rig(); const m = manifest(); const raw = JSON.stringify(m);
    r.files.set("manifest.json", Buffer.from(raw)); r.files.set("payload/python/runtime.tar.gz", Buffer.from("python bytes")); r.files.set("payload/requirements.lock", Buffer.from("lock bytes"));
    expect(validatePayload(m, "payload", r.deps)).toBeNull();
    const first = await provisionRuntime("manifest.json", "payload", "user/runtime", r.deps);
    expect(first).toEqual({ state: "ready", python: "user/runtime/python/python.exe", reused: false });
    expect(r.files.get("user/runtime/.memex-runtime.json")?.toString()).toContain("manifestSha256");
    const second = await provisionRuntime("manifest.json", "payload", "user/runtime", r.deps);
    expect(second).toEqual({ state: "ready", python: "user/runtime/python/python.exe", reused: true });
  });

  it("rejects a modified archive before extraction", () => {
    const r = rig(); const m = manifest(); r.files.set("payload/python/runtime.tar.gz", Buffer.from("changed")); r.files.set("payload/requirements.lock", Buffer.from("lock bytes"));
    expect(validatePayload(m, "payload", r.deps)).toContain("integrity check");
  });
});
