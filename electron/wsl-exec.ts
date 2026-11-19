/**
 * Shared WSL plumbing for the features that keep their own Linux distro (decomp.wtf,
 * the agent sandbox): run wsl.exe and read its output, turn WSL 2 on with the user's
 * permission, and download a file while hashing it.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { decodeWslOutput } from "./decomp-pure";

export const WSL_ENV = { ...process.env, WSL_UTF8: "1" };

export function wsl(
  args: string[],
  opts: { timeoutMs?: number; onLine?: (line: string) => void; input?: string | Buffer } = {},
): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn("wsl.exe", args, {
      windowsHide: true,
      env: WSL_ENV,
      stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let pending = "";
    const feed = (d: Buffer) => {
      chunks.push(d);
      if (!opts.onLine) return;
      pending += decodeWslOutput(d);
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const l of lines) if (l.trim()) opts.onLine(l);
    };
    child.stdout?.on("data", feed);
    child.stderr?.on("data", feed);
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    const timer = opts.timeoutMs ? setTimeout(() => child.kill(), opts.timeoutMs) : null;
    child.on("error", () => { if (timer) clearTimeout(timer); resolve({ code: -1, output: "" }); });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (pending.trim()) opts.onLine?.(pending);
      resolve({ code: code ?? -1, output: decodeWslOutput(Buffer.concat(chunks)).trim() });
    });
  });
}

/** `wsl --install --no-distribution`, elevated: Windows shows its own permission prompt. */
export function elevatedWslInstall(): Promise<number> {
  return new Promise((resolve) => {
    const ps = "$p = Start-Process -FilePath wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs -Wait -PassThru; exit $p.ExitCode";
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true }, (err) => {
      resolve(err ? ((err as { code?: number }).code ?? 1) : 0);
    });
  });
}

/** Download `url` to `dest` and return its SHA-256 (hex). */
export async function download(url: string, dest: string, userAgent: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": userAgent } });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status}) for ${new URL(url).host}`);
  const hash = createHash("sha256");
  const out = createWriteStream(dest);
  const source = Readable.fromWeb(res.body as never);
  source.on("data", (c: Buffer) => hash.update(c));
  await pipeline(source, out);
  return hash.digest("hex");
}

/** Names of the installed WSL distros. */
export async function wslDistros(): Promise<string[] | null> {
  const r = await wsl(["--list", "--quiet"], { timeoutMs: 30_000 });
  if (r.code !== 0) return null;
  return r.output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}
