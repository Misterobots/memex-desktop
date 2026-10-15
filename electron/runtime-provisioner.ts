/**
 * Installs the native Python runtime from a release-provided, offline payload.
 *
 * This deliberately has no network capability. A release builder vendors a
 * relocatable Python archive and a hash-locked wheelhouse; the desktop only
 * verifies those bytes, stages an install, then atomically marks it usable.
 */

export interface NativeRuntimeManifest {
  schema: 1;
  /** False in source control: release engineering sets this only after vendoring every payload byte. */
  complete: boolean;
  python: { archive: string; sha256: string; executable: string };
  requirements: { lock: string; sha256: string; wheelhouse: string };
}

export type ProvisionResult =
  | { state: "ready"; python: string; reused: boolean }
  | { state: "unavailable"; error: string };

export interface ProvisionDeps {
  exists(path: string): boolean;
  read(path: string): Buffer;
  sha256(value: Buffer | string): string;
  write(path: string, text: string): void;
  mkdir(path: string): void;
  remove(path: string): void;
  /** Promotes a fully staged runtime, rolling an old one back if the swap fails. */
  promote(staging: string, destination: string): void;
  extractArchive(archive: string, destination: string): Promise<void>;
  run(command: string, args: string[], cwd: string): Promise<{ code: number; output: string }>;
}

export const RUNTIME_MARKER = ".memex-runtime.json";
const join = (...parts: string[]) => parts.join("/").replace(/[\\/]+/g, "/");

function safeRelative(value: string): boolean {
  return !!value && !value.includes("\\") && !value.startsWith("/") && !value.split("/").some((part) => part === "" || part === "." || part === "..");
}

export function parseManifest(raw: string): NativeRuntimeManifest | { error: string } {
  try {
    const m = JSON.parse(raw) as NativeRuntimeManifest;
    const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/i.test(v);
    if (m.schema !== 1 || typeof m.complete !== "boolean" || !m.python || !m.requirements ||
        !safeRelative(m.python.archive) || !safeRelative(m.python.executable) || !safeRelative(m.requirements.lock) || !safeRelative(m.requirements.wheelhouse) ||
        !hash(m.python.sha256) || !hash(m.requirements.sha256)) return { error: "The native runtime manifest is malformed." };
    return m;
  } catch { return { error: "The native runtime manifest could not be read." }; }
}

/** Returns an error before any filesystem mutation when a release has no complete offline runtime payload. */
export function validatePayload(manifest: NativeRuntimeManifest, payloadDir: string, deps: Pick<ProvisionDeps, "exists" | "read" | "sha256">): string | null {
  if (!manifest.complete) return "This build does not include the native runtime payload yet. It is safe to keep using your configured external harness.";
  const python = join(payloadDir, manifest.python.archive);
  const requirements = join(payloadDir, manifest.requirements.lock);
  const wheelhouse = join(payloadDir, manifest.requirements.wheelhouse);
  if (!deps.exists(python) || !deps.exists(requirements) || !deps.exists(wheelhouse)) return "The native runtime payload is incomplete. Reinstall this version of Memex Desktop.";
  if (deps.sha256(deps.read(python)) !== manifest.python.sha256 || deps.sha256(deps.read(requirements)) !== manifest.requirements.sha256) return "The native runtime payload failed its integrity check. Reinstall this version of Memex Desktop.";
  return null;
}

function markerFor(manifest: NativeRuntimeManifest, manifestText: string, sha256: ProvisionDeps["sha256"]) {
  return JSON.stringify({ schema: 1, manifestSha256: sha256(manifestText), executable: manifest.python.executable });
}

export async function provisionRuntime(
  manifestPath: string,
  payloadDir: string,
  runtimeDir: string,
  deps: ProvisionDeps,
): Promise<ProvisionResult> {
  if (!deps.exists(manifestPath)) return { state: "unavailable", error: "This build has no native runtime manifest." };
  let raw: string;
  try { raw = deps.read(manifestPath).toString("utf8"); } catch { return { state: "unavailable", error: "The native runtime manifest could not be read." }; }
  const parsed = parseManifest(raw);
  if ("error" in parsed) return { state: "unavailable", error: parsed.error };
  const payloadError = validatePayload(parsed, payloadDir, deps);
  if (payloadError) return { state: "unavailable", error: payloadError };

  const markerPath = join(runtimeDir, RUNTIME_MARKER);
  const python = join(runtimeDir, parsed.python.executable);
  const marker = markerFor(parsed, raw, deps.sha256);
  if (deps.exists(python) && deps.exists(markerPath)) {
    try { if (deps.read(markerPath).toString("utf8") === marker) return { state: "ready", python, reused: true }; } catch { /* restage below */ }
  }

  const staging = `${runtimeDir}.staging`;
  deps.remove(staging);
  deps.mkdir(staging);
  try {
    await deps.extractArchive(join(payloadDir, parsed.python.archive), staging);
    const stagedPython = join(staging, parsed.python.executable);
    if (!deps.exists(stagedPython)) throw new Error("The Python archive did not contain its declared executable.");
    const installed = await deps.run(stagedPython, ["-I", "-m", "pip", "install", "--no-index", "--require-hashes", "--find-links", join(payloadDir, parsed.requirements.wheelhouse), "-r", join(payloadDir, parsed.requirements.lock)], staging);
    if (installed.code !== 0) throw new Error(`Offline dependency installation failed: ${installed.output.slice(-1_000)}`);
    deps.write(join(staging, RUNTIME_MARKER), marker);
    const started = await deps.run(stagedPython, ["-I", "-c", "import sys; print(sys.executable)"], staging);
    if (started.code !== 0) throw new Error("The provisioned Python could not start.");
    deps.promote(staging, runtimeDir);
    return { state: "ready", python, reused: false };
  } catch (error: any) {
    deps.remove(staging);
    return { state: "unavailable", error: error?.message ?? "Native runtime provisioning failed." };
  }
}
