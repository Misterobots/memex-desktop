/** H1–H3 desktop controls: C1 (pinned image layer, base unchanged) and C3 (the PTY fallback only execs into the container). */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { harnessPtyArgv } from "../harness-pty";
import { CONTAINERFILE, HARNESS_CONTAINERFILE, HARNESS_IMAGE, HARNESS_PACKAGES, SANDBOX_IMAGE } from "../sandbox-pure";

const POLICY = readFileSync(resolve(__dirname, "../../runtime/agents/harness/policy.py"), "utf8");

describe("C1: the harness image layer", () => {
  it("pins exactly the versions and image tag the runtime expects", () => {
    expect(POLICY).toContain(`HARNESS_IMAGE = "${HARNESS_IMAGE}"`);
    for (const p of HARNESS_PACKAGES) {
      expect(POLICY).toContain(`("${p.name}", "${p.version}")`);
      expect(HARNESS_CONTAINERFILE).toContain(`npm pack ${p.name}@${p.version}`);
      expect(HARNESS_CONTAINERFILE).toContain(p.integrity);
      expect(p.integrity).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
    }
    expect(HARNESS_CONTAINERFILE).toContain("integrity mismatch");
    expect(HARNESS_CONTAINERFILE.split("\n").at(-2)).toBe("USER dev");
  });

  it("is a layer on the sandbox image, which itself carries no harness CLI", () => {
    expect(HARNESS_CONTAINERFILE.startsWith(`FROM ${SANDBOX_IMAGE}\n`)).toBe(true);
    expect(CONTAINERFILE).not.toMatch(/claude|codex/i);
  });
});

describe("C3: the PTY fallback", () => {
  it("opens a shell inside the harness container through the sandbox's podman, never a host CLI", () => {
    const { file, args } = harnessPtyArgv("memex-harness-coord-1-w1");
    expect(file).toBe("wsl.exe");
    expect(args.slice(4, 7)).toEqual(["--exec", "podman", "exec"]);
    expect(args).not.toContain("claude");
    expect(args).not.toContain("codex");
    for (const bad of ["memex-session-x", "bash", "memex-harness-x; rm -rf /", "../memex-harness-x"]) {
      expect(() => harnessPtyArgv(bad)).toThrow();
    }
  });
});
