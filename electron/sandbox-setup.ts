/**
 * Sets up and runs the agent sandbox (see sandbox-pure.ts for the design).
 *
 *   setupSandbox  — WSL 2 (with the user's permission), the distro from a pinned Alpine
 *                   image, Podman, a per-machine TLS identity, and the sandbox image.
 *   startEngine   — the engine plus its mutual-TLS listener, held for the app's lifetime;
 *                   writes the engine file the runtime reads, once the engine answers.
 *   stopEngine    — stops it and removes the engine file, so the runtime sees "no engine".
 *
 * Nothing here runs unless the user chose Code and confirmed sandbox setup.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import * as https from "node:https";
import * as net from "node:net";
import * as path from "node:path";
import { toLf } from "./decomp-pure";
import {
  ALPINE_ROOTFS, BASE_IMAGE, CONTAINERFILE, DISTRO_SETUP_SCRIPT, ENGINE_SCRIPT, HARNESS_CONTAINERFILE, HARNESS_IMAGE, SANDBOX_DISTRO, SANDBOX_IMAGE,
  SANDBOX_VERSION, TLS_SCRIPT, engineConfig, hasSandboxDistro, type EngineConfig, type SandboxSetupResult, type SandboxStatus,
} from "./sandbox-pure";
import { WSL_ENV, download, elevatedWslInstall, wsl, wslDistros } from "./wsl-exec";

const UA = "memex-desktop-sandbox-setup (+https://github.com/Misterobots/memex-desktop)";

export interface SandboxPaths {
  /** userData/sandbox — the distro's disk, TLS client set, engine file and setup marker. */
  root: string;
}

const p = (root: string) => ({
  distro: path.join(root, "wsl"),
  tls: path.join(root, "tls"),
  engine: path.join(root, "engine.json"),
  marker: path.join(root, "installed.json"),
  work: path.join(root, "setup"),
});

let setupRunning = false;
let engine: ChildProcess | null = null;
let engineStarting: Promise<SandboxStatus> | null = null;
const listeners = new Set<(s: SandboxStatus) => void>();

export function onSandboxStatus(listener: (s: SandboxStatus) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function announce(s: SandboxStatus): SandboxStatus {
  listeners.forEach((l) => l(s));
  return s;
}

function supported(): boolean {
  return process.platform === "win32" && (process.arch === "x64" || process.env.PROCESSOR_ARCHITEW6432 === "AMD64");
}

async function installedVersion(root: string): Promise<number> {
  try { return Number(JSON.parse(await readFile(p(root).marker, "utf8")).version) || 0; } catch { return 0; }
}

export async function sandboxStatus(paths: SandboxPaths): Promise<SandboxStatus> {
  if (!supported()) return { state: "unsupported", detail: "The sandbox needs 64-bit Windows with WSL 2." };
  if ((await wsl(["--version"], { timeoutMs: 30_000 })).code !== 0) {
    return { state: "wsl-missing", detail: "WSL 2 is not turned on yet." };
  }
  if (!hasSandboxDistro(await wslDistros()) || (await installedVersion(paths.root)) < SANDBOX_VERSION) {
    return { state: "not-installed", detail: "The sandbox has not been set up on this machine." };
  }
  if (engine && engine.exitCode === null) return { state: "running", detail: "The sandbox is running." };
  return { state: "stopped", detail: "The sandbox is set up but not running." };
}

/** Run a script inside the sandbox distro as root, streaming its output to `log`. */
async function runScript(script: string, args: string[], log: (l: string) => void, timeoutMs = 20 * 60_000) {
  return wsl(["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "sh", "-s", "--", ...args], { input: toLf(script), onLine: log, timeoutMs });
}

export async function setupSandbox(paths: SandboxPaths, log: (line: string) => void): Promise<SandboxSetupResult> {
  if (!supported()) return { status: "unsupported", message: "The sandbox needs 64-bit Windows with WSL 2." };
  if (setupRunning) return { status: "error", message: "Sandbox setup is already running." };
  setupRunning = true;
  const dirs = p(paths.root);
  try {
    log("Checking WSL 2…");
    if ((await wsl(["--version"], { timeoutMs: 30_000 })).code !== 0) {
      log("Turning on WSL 2 (Windows will ask for permission)…");
      const exit = await elevatedWslInstall();
      if ((await wsl(["--version"], { timeoutMs: 30_000 })).code !== 0) {
        return exit !== 0
          ? { status: "error", message: `Turning on WSL 2 didn't work (exit code ${exit}). Run "wsl --install --no-distribution" in an administrator PowerShell, restart Windows, then set up the sandbox again.` }
          : { status: "restart-required", message: "WSL 2 is turned on. Restart Windows, then set up the sandbox again." };
      }
    }

    await stopEngine(paths);
    const distroExists = hasSandboxDistro(await wslDistros());
    if (distroExists) {
      // This distro may contain a working engine and image even when the Windows-side
      // marker was lost (for example, after setup was interrupted). Never unregister it
      // as an implicit repair: that destroys its disk. Reuse a recognizable Alpine/Podman
      // install and leave an unknown/broken distro untouched for explicit inspection.
      log("Checking the existing sandbox Linux; its data will be kept…");
      const alpine = await wsl(["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "grep", "-q", "3[.]20", "/etc/os-release"], { timeoutMs: 30_000 });
      const podman = await wsl(["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "podman", "--version"], { timeoutMs: 30_000 });
      if (alpine.code !== 0 || podman.code !== 0) {
        return { status: "error", message: "An existing memex-sandbox distro is not a recognized Alpine 3.20/Podman install. It was left untouched; inspect or remove that distro explicitly before retrying setup." };
      }
    }

    const rootfs = path.join(dirs.work, ALPINE_ROOTFS.file);
    let rootfsReady = false;
    const ensureRootfs = async () => {
      if (rootfsReady) return true;
      await mkdir(dirs.work, { recursive: true });
      log("Downloading the sandbox's Linux base (Alpine, about 3.5 MB)…");
      const sum = await download(ALPINE_ROOTFS.url, rootfs, UA);
      if (sum !== ALPINE_ROOTFS.sha256) {
        log("The downloaded Linux base did not match its published checksum.");
        return false;
      }
      rootfsReady = true;
      return true;
    };

    if (!distroExists) {
      if (!(await ensureRootfs())) {
        return { status: "error", message: "The downloaded Linux base did not match its published checksum, so it was not used." };
      }
      log("Creating the sandbox's Linux (WSL distro)…");
      await mkdir(dirs.distro, { recursive: true });
      if ((await wsl(["--import", SANDBOX_DISTRO, dirs.distro, rootfs, "--version", "2"], { onLine: log, timeoutMs: 300_000 })).code !== 0) {
        return { status: "error", message: "WSL could not create the sandbox's Linux. WSL 2 needs virtualization turned on in your PC's BIOS/UEFI." };
      }
    } else {
      log("Reusing the existing sandbox Linux; no distro replacement will occur.");
    }

    log("Installing the container engine (Podman, about 90 MB)…");
    if ((await runScript(DISTRO_SETUP_SCRIPT, [], log)).code !== 0) {
      return { status: "error", message: "Installing the container engine failed (see the log above)." };
    }

    log("Creating this machine's private sandbox certificates…");
    if ((await runScript(TLS_SCRIPT, [], log)).code !== 0) {
      return { status: "error", message: "Creating the sandbox certificates failed (see the log above)." };
    }
    await rm(dirs.tls, { recursive: true, force: true });
    await mkdir(dirs.tls, { recursive: true });
    for (const name of ["ca.pem", "cert.pem", "key.pem"]) {
      const r = await wsl(["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "cat", `/opt/memex/tls/${name}`], { timeoutMs: 30_000 });
      if (r.code !== 0 || !r.output.includes("-----BEGIN")) {
        return { status: "error", message: `Reading the sandbox certificate ${name} failed.` };
      }
      await writeFile(path.join(dirs.tls, name), r.output + "\n", { encoding: "utf8", mode: 0o600 });
    }

    log("Building the sandbox image (agent tools: git, ripgrep, Python, Node)…");
    // The base goes in over stdin, so it does not matter whether WSL sees this folder.
    const baseImage = await wsl(["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "podman", "image", "exists", BASE_IMAGE], { timeoutMs: 30_000 });
    if (baseImage.code !== 0) {
      if (!(await ensureRootfs())) {
        return { status: "error", message: "The downloaded Linux base did not match its published checksum, so it was not used." };
      }
      const imported = await wsl(["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "podman", "import", "-", BASE_IMAGE],
        { input: await readFile(rootfs), onLine: log, timeoutMs: 300_000 });
      if (imported.code !== 0) return { status: "error", message: "Importing the sandbox's base image failed (see the log above)." };
    }
    const build = [
      "#!/bin/sh", "set -e",
      "mkdir -p /opt/memex/image",
      "cat > /opt/memex/image/Containerfile <<'MEMEX_EOF'",
      CONTAINERFILE.trimEnd(),
      "MEMEX_EOF",
      `podman build -t ${SANDBOX_IMAGE} /opt/memex/image`,
      "",
    ].join("\n");
    if ((await runScript(build, [], log)).code !== 0) {
      return { status: "error", message: "Building the sandbox image failed (see the log above)." };
    }

    await writeFile(dirs.marker, JSON.stringify({ version: SANDBOX_VERSION, at: new Date().toISOString() }), "utf8");
    log("Starting the sandbox…");
    const started = await startEngine(paths);
    if (started.state !== "running") return { status: "error", message: started.detail };
    log("The sandbox is ready.");
    return { status: "ok" };
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : "Sandbox setup failed." };
  } finally {
    setupRunning = false;
    void rm(dirs.work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Plan H1 (C1): build the external-harness image on demand (it downloads the two CLIs, so it's not part of the base
 * setup). Needs the sandbox to be set up. Each CLI tarball is checked against its pinned sha512 before install.
 */
export async function buildHarnessImage(log: (line: string) => void): Promise<SandboxSetupResult> {
  if (!supported()) return { status: "error", message: "The sandbox needs Windows with WSL." };
  const exists = await wsl(["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "podman", "image", "exists", HARNESS_IMAGE], { timeoutMs: 30_000 });
  if (exists.code === 0) return { status: "ok" };
  const sandbox = await wsl(["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "podman", "image", "exists", SANDBOX_IMAGE], { timeoutMs: 30_000 });
  if (sandbox.code !== 0) return { status: "error", message: "Set up the sandbox first; the harness image builds on it." };
  const build = [
    "#!/bin/sh", "set -e",
    "mkdir -p /opt/memex/harness-image",
    "cat > /opt/memex/harness-image/Containerfile <<'MEMEX_EOF'",
    HARNESS_CONTAINERFILE.trimEnd(),
    "MEMEX_EOF",
    `podman build -t ${HARNESS_IMAGE} /opt/memex/harness-image`,
    "",
  ].join("\n");
  if ((await runScript(build, [], log)).code !== 0) {
    return { status: "error", message: "Building the harness image failed (see the log above)." };
  }
  return { status: "ok" };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/** One mutual-TLS GET /_ping. Proves the engine answers and that the client identity works. */
function ping(cfg: EngineConfig): Promise<boolean> {
  return new Promise((resolve) => {
    let ca: Buffer, cert: Buffer, key: Buffer;
    try {
      ca = readFileSync(cfg.tls.ca); cert = readFileSync(cfg.tls.cert); key = readFileSync(cfg.tls.key);
    } catch { return resolve(false); }
    const req = https.request(
      { host: cfg.host, port: cfg.port, path: "/_ping", method: "GET", ca, cert, key, servername: "localhost", timeout: 3000 },
      (res) => { res.resume(); resolve(res.statusCode === 200); },
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.end();
  });
}

export function startEngine(paths: SandboxPaths): Promise<SandboxStatus> {
  if (engineStarting) return engineStarting;
  engineStarting = (async () => {
    try {
      const status = await sandboxStatus(paths);
      if (status.state === "running" || status.state !== "stopped") return announce(status);
      const dirs = p(paths.root);
      // A crash or forced exit can leave the previous engine's file behind; never let the
      // runtime read an address nothing is listening on.
      await rm(dirs.engine, { force: true });
      const port = await freePort();
      const cfg = engineConfig(port, dirs.tls, path.join);
      const child = spawn("wsl.exe", ["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "sh", "-s", "--", String(port)], {
        windowsHide: true, env: WSL_ENV, stdio: ["pipe", "ignore", "ignore"],
      });
      child.stdin?.end(toLf(ENGINE_SCRIPT));
      engine = child;
      child.on("exit", () => {
        if (engine === child) {
          engine = null;
          void rm(dirs.engine, { force: true });
          announce({ state: "stopped", detail: "The sandbox stopped." });
        }
      });
      for (let i = 0; i < 60 && child.exitCode === null; i++) {
        if (await ping(cfg)) {
          await writeFile(dirs.engine, JSON.stringify(cfg, null, 2), "utf8");
          return announce({ state: "running", detail: "The sandbox is running." });
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      child.kill();
      return announce({ state: "stopped", detail: "The sandbox's container engine did not answer." });
    } finally {
      engineStarting = null;
    }
  })();
  return engineStarting;
}

export async function stopEngine(paths: SandboxPaths): Promise<void> {
  const child = engine;
  engine = null;
  await rm(p(paths.root).engine, { force: true }).catch(() => undefined);
  child?.kill();
  // Ends the engine, the listener and any run containers with them.
  await wsl(["--terminate", SANDBOX_DISTRO], { timeoutMs: 30_000 });
  if (child) announce({ state: "stopped", detail: "The sandbox stopped." });
}

/** Path of the engine file the runtime reads (MEMEX_SANDBOX_CONFIG). */
export function engineFile(paths: SandboxPaths): string {
  return p(paths.root).engine;
}
