import { describe, expect, it } from "vitest";
import {
  ALPINE_ROOTFS, CONTAINERFILE, ENGINE_SCRIPT, SANDBOX_DISTRO, SANDBOX_IMAGE, TLS_SCRIPT, engineConfig, hasSandboxDistro,
} from "../sandbox-pure";

describe("sandbox-pure", () => {
  it("finds the sandbox distro in wsl's list, and only that one", () => {
    expect(hasSandboxDistro(["Ubuntu", "memex-sandbox", "decomp-wtf"])).toBe(true);
    expect(hasSandboxDistro(["Ubuntu", "memex-sandbox-proto"])).toBe(false);
    expect(hasSandboxDistro(null)).toBe(false);
    expect(SANDBOX_DISTRO).toBe("memex-sandbox");
  });

  it("pins the base image by checksum", () => {
    expect(ALPINE_ROOTFS.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ALPINE_ROOTFS.url.startsWith("https://")).toBe(true);
  });

  it("only ever exposes the engine behind mutual TLS on loopback", () => {
    expect(ENGINE_SCRIPT).toContain("unix://");
    expect(ENGINE_SCRIPT).toMatch(/OPENSSL-LISTEN:\$PORT,bind=127\.0\.0\.1,.*verify=1/);
    expect(ENGINE_SCRIPT).not.toMatch(/tcp:\/\/|tcp:0\.0\.0\.0/);
    expect(TLS_SCRIPT).toContain("clientAuth");
    expect(TLS_SCRIPT).toContain("IP:127.0.0.1");
  });

  it("builds an image whose agents run as an unprivileged user in /workspace", () => {
    expect(CONTAINERFILE).toContain("adduser -D -s /bin/bash dev");
    expect(CONTAINERFILE.trimEnd().endsWith("USER dev")).toBe(true);
  });

  it("describes the engine to the runtime with WSL path translation", () => {
    const cfg = engineConfig(40123, "C:\\data\\sandbox\\tls", (...p: string[]) => p.join("\\"));
    expect(cfg).toMatchObject({ host: "127.0.0.1", port: 40123, image: SANDBOX_IMAGE, network: "podman", pathStyle: "wsl" });
    expect(cfg.tls.key).toBe("C:\\data\\sandbox\\tls\\key.pem");
  });
});
