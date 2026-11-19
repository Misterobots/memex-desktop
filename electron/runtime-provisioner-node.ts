/** Windows/Node adapter for the offline runtime provisioner. */
import { execFile, spawn } from "child_process";
import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import type { ProvisionDeps } from "./runtime-provisioner";

const runFile = (command: string, args: string[], cwd: string) => new Promise<{ code: number; output: string }>((resolve) => {
  const child = spawn(command, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (d) => { output += String(d); });
  child.stderr.on("data", (d) => { output += String(d); });
  child.on("error", (error) => resolve({ code: 1, output: error.message }));
  child.on("exit", (code) => resolve({ code: code ?? 1, output }));
});

/** Windows' own bsdtar, by absolute path. A bare `tar.exe` resolves through PATH, and an
 * app started from Git Bash finds Git's GNU tar first, which reads `C:/…` as a remote
 * host named `C` and fails with "Cannot connect to C: resolve failed". */
export function systemTar(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.windir || "C:\\Windows";
  return join(root, "System32", "tar.exe");
}

function extractArchive(archive: string, destination: string): Promise<void> {
  if (/\.tar\.gz$/i.test(archive) || /\.tgz$/i.test(archive)) {
    return new Promise((resolve, reject) => {
      execFile(systemTar(), ["-xzf", archive, "-C", destination], { windowsHide: true }, (error) => error ? reject(error) : resolve());
    });
  }
  return new Promise((resolve, reject) => {
    // Arguments are passed directly, not interpolated into PowerShell source.
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Expand-Archive -LiteralPath $args[0] -DestinationPath $args[1] -Force", archive, destination], { windowsHide: true }, (error) => error ? reject(error) : resolve());
  });
}

/** All paths originate from Electron's userData directory or its packaged resources. */
export function nodeProvisionDeps(): ProvisionDeps {
  return {
    exists: existsSync,
    read: readFileSync,
    sha256: (value) => createHash("sha256").update(value).digest("hex"),
    write: (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, "utf8"); },
    mkdir: (path) => mkdirSync(path, { recursive: true }),
    remove: (path) => rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
    extractArchive,
    run: runFile,
    promote: (staging, destination) => {
      const backup = `${destination}.previous`;
      rmSync(backup, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      let movedOld = false;
      try {
        if (existsSync(destination)) { renameSync(destination, backup); movedOld = true; }
        renameSync(staging, destination);
        if (movedOld) rmSync(backup, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch (error) {
        try { if (movedOld && !existsSync(destination)) renameSync(backup, destination); } catch { /* retain backup for recovery */ }
        throw error;
      }
    },
  };
}
