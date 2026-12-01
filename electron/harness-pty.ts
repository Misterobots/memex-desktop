/**
 * Plan H1 (C3): the terminal fallback for an external-harness member. It only ever opens a shell *inside* that
 * member's container, through the sandbox distro's podman. It never runs `claude` or `codex` on the host, and it
 * refuses any container that isn't a Memex harness container.
 */
import { SANDBOX_DISTRO } from "./sandbox-pure";

const HARNESS_NAME = /^memex-harness-[A-Za-z0-9_-]{1,100}$/;

export function harnessPtyArgv(containerName: string): { file: string; args: string[] } {
  if (!HARNESS_NAME.test(containerName)) {
    throw new Error("Only a Memex harness container can be opened here.");
  }
  return { file: "wsl.exe", args: ["-d", SANDBOX_DISTRO, "-u", "root", "--exec", "podman", "exec", "-it", "--user", "dev", containerName, "sh"] };
}
