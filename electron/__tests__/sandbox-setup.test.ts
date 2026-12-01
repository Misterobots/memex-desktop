import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// vite-plugin-electron-renderer's require-based Node shims cannot execute in Vitest ESM.
vi.mock("node:fs", () => process.getBuiltinModule("node:fs"));
vi.mock("node:fs/promises", () => process.getBuiltinModule("node:fs/promises"));
vi.mock("node:os", () => process.getBuiltinModule("node:os"));
vi.mock("node:path", () => {
  const actual = process.getBuiltinModule("node:path");
  return { ...actual, default: actual };
});
vi.mock("node:child_process", () => process.getBuiltinModule("node:child_process"));
vi.mock("node:https", () => process.getBuiltinModule("node:https"));
vi.mock("node:net", () => process.getBuiltinModule("node:net"));

const { wsl, wslDistros } = vi.hoisted(() => ({
  wsl: vi.fn(),
  wslDistros: vi.fn(),
}));

vi.mock("../wsl-exec", () => ({
  WSL_ENV: {},
  download: vi.fn(),
  elevatedWslInstall: vi.fn(),
  wsl,
  wslDistros,
}));

import { setupSandbox } from "../sandbox-setup";

let root = "";

beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(join(tmpdir(), "memex-sandbox-setup-test-"));
  wslDistros.mockResolvedValue(["Ubuntu", "memex-sandbox"]);
  wsl.mockImplementation(async (args: string[], opts?: { input?: string }) => {
    if (args[0] === "--version" || args[0] === "--terminate") return { code: 0, output: "" };
    if (args.includes("grep") || args.includes("--version")) return { code: 0, output: "Alpine 3.20 / Podman 5" };
    if (args.includes("cat")) return { code: 0, output: "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----" };
    if (args.includes("exists")) return { code: 0, output: "" };
    if (opts?.input?.includes("podman build")) return { code: 1, output: "fixture build failure" };
    return { code: 0, output: "" };
  });
});

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform !== "win32")("setupSandbox existing distro safety", () => {
  it("reuses a recognized distro and never unregisters it during a failed repair", async () => {
    const result = await setupSandbox({ root }, () => undefined);

    expect(result.status).toBe("error");
    expect(wsl.mock.calls.some(([args]) => (args as string[]).includes("--unregister"))).toBe(false);
    expect(wsl.mock.calls.some(([args]) => (args as string[]).includes("--import"))).toBe(false);
  });
});
