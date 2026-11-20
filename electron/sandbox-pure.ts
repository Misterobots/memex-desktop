/**
 * The agent sandbox: an app-owned WSL 2 distro running a container engine (Podman), so
 * every coordinated run gets its own disposable container without Docker Desktop.
 *
 * This file holds what is fixed and testable — names, the pinned base image, the
 * scripts run inside the distro, and the engine description handed to the runtime.
 * electron/sandbox-setup.ts does the I/O.
 *
 * Security shape:
 *   - The engine's API is a Unix socket inside the distro. The only way in from Windows
 *     is a TLS listener on 127.0.0.1 that requires a client certificate signed by a CA
 *     generated on this machine at setup (mutual TLS). Other programs, and other WSL
 *     distros sharing the same network, cannot drive the engine without that key.
 *   - The client certificate and key live in the app's own data folder; the runtime
 *     reads them from there.
 */

export const SANDBOX_DISTRO = "memex-sandbox";
/** Bump when the setup below changes, so an older install is redone. */
export const SANDBOX_VERSION = 1;

export const ALPINE_ROOTFS = {
  url: "https://dl-cdn.alpinelinux.org/alpine/v3.20/releases/x86_64/alpine-minirootfs-3.20.3-x86_64.tar.gz",
  sha256: "d4e6fd67dcf75e40c451560ac7265166c2b72a0f38ddc9aae756a7de3d1efa0c",
  file: "alpine-minirootfs-3.20.3-x86_64.tar.gz",
} as const;

export const BASE_IMAGE = "localhost/memex/sandbox-base:3.20";
export const SANDBOX_IMAGE = "localhost/memex/dev-sandbox:1";
export const SANDBOX_NETWORK = "podman";

/** Packages for the distro itself: the engine, overlay storage, and the TLS front door. */
export const DISTRO_SETUP_SCRIPT = [
  "#!/bin/sh",
  "set -e",
  "apk update",
  "apk add --no-cache podman fuse-overlayfs socat openssl",
  "mkdir -p /opt/memex /run/memex",
  "",
].join("\n");

/** A fresh CA, server certificate (127.0.0.1) and client certificate in /opt/memex/tls.
 * Private keys are 0600. The app reads the client set back over wsl.exe's output rather
 * than through a shared folder, so nothing depends on both sides seeing the same path. */
export const TLS_SCRIPT = [
  "#!/bin/sh",
  "set -e",
  "D=/opt/memex/tls",
  'rm -rf "$D" && mkdir -p "$D" && cd "$D"',
  "openssl req -x509 -newkey rsa:3072 -nodes -keyout ca-key.pem -out ca.pem -days 3650 -subj /CN=memex-sandbox-ca 2>/dev/null",
  "openssl req -newkey rsa:3072 -nodes -keyout server-key.pem -out server.csr -subj /CN=127.0.0.1 2>/dev/null",
  "printf 'subjectAltName=IP:127.0.0.1,DNS:localhost\\nextendedKeyUsage=serverAuth\\n' > server.ext",
  "openssl x509 -req -in server.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -out server.pem -days 3650 -extfile server.ext 2>/dev/null",
  "openssl req -newkey rsa:3072 -nodes -keyout key.pem -out client.csr -subj /CN=memex-runtime 2>/dev/null",
  "printf 'extendedKeyUsage=clientAuth\\n' > client.ext",
  "openssl x509 -req -in client.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -out cert.pem -days 3650 -extfile client.ext 2>/dev/null",
  "rm -f ./*.csr ./*.ext ./*.srl",
  "chmod 600 ./*key.pem",
  "",
].join("\n");

/** The image each run's container starts from: the tools agents use, as user `dev`. */
export const CONTAINERFILE = [
  `FROM ${BASE_IMAGE}`,
  "RUN apk add --no-cache bash git ripgrep python3 py3-pip nodejs npm coreutils findutils grep sed diffutils patch curl ca-certificates \\",
  " && adduser -D -s /bin/bash dev \\",
  " && mkdir -p /workspace && chown dev:dev /workspace",
  "WORKDIR /workspace",
  "USER dev",
  "",
].join("\n");

/**
 * Plan H1 (C1): the external-harness image, a layer on top of SANDBOX_IMAGE (which stays unchanged). The CLI versions
 * are pinned, and each package tarball is checked against its published sha512 integrity before it is installed.
 * Must match runtime/agents/harness/policy.py (PINNED, HARNESS_IMAGE); a test checks that.
 */
export const HARNESS_PACKAGES = [
  { name: "@anthropic-ai/claude-code", version: "2.1.329", integrity: "sha512-WQ7RY331gsODjOoDBbeG1fjMfKY1Ur9yxWAOI9SgdLZvqA9sAREaezXt7e3uNbHlgjVAZg1IqlJT1J7WKViEFA==" },
  { name: "@openai/codex", version: "0.171.0", integrity: "sha512-1IOFzL2Xg86tLdw6kDo3GoKbkQENgQi7TI6rlEvN132R7ngSw7SNOIQoTcnKzSZZ8kf9N9GynCweSoaFbqk2Eg==" },
] as const;
export const HARNESS_IMAGE = "localhost/memex/harness:claude-2.1.329-codex-0.171.0";

export const HARNESS_CONTAINERFILE = [
  `FROM ${SANDBOX_IMAGE}`,
  "USER root",
  "RUN apk add --no-cache openssl",
  "WORKDIR /opt/memex/pkgs",
  ...HARNESS_PACKAGES.flatMap((p) => [
    `RUN npm pack ${p.name}@${p.version} --silent > /tmp/tgz && TGZ=$(cat /tmp/tgz) \\`,
    ` && SUM="sha512-$(openssl dgst -sha512 -binary "$TGZ" | base64 -w0)" \\`,
    ` && [ "$SUM" = "${p.integrity}" ] || { echo "${p.name}@${p.version} integrity mismatch"; exit 1; } \\`,
    ` && npm install -g --no-fund --no-audit "./$TGZ" && rm -f "$TGZ"`,
  ]),
  "RUN rm -rf /opt/memex/pkgs /root/.npm",
  "WORKDIR /workspace",
  "USER dev",
  "",
].join("\n");

/** Runs for as long as the app holds it: the engine on a Unix socket, and the mutual-TLS
 * listener in front of it on 127.0.0.1:$1. Exits (taking the listener down) if either dies. */
export const ENGINE_SCRIPT = [
  "#!/bin/sh",
  'PORT="$1"',
  "S=/run/memex/podman.sock",
  "mkdir -p /run/memex && rm -f $S",
  "podman system service --time=0 unix://$S &",
  "i=0; while [ ! -S $S ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done",
  "[ -S $S ] || { echo 'engine did not start'; exit 1; }",
  "echo engine-ready",
  "exec socat OPENSSL-LISTEN:$PORT,bind=127.0.0.1,reuseaddr,fork,cert=/opt/memex/tls/server.pem,key=/opt/memex/tls/server-key.pem,cafile=/opt/memex/tls/ca.pem,verify=1 UNIX-CONNECT:$S",
  "",
].join("\n");

/** What the runtime reads (MEMEX_SANDBOX_CONFIG) to reach the engine. */
export interface EngineConfig {
  host: string;
  port: number;
  tls: { ca: string; cert: string; key: string };
  image: string;
  network: string;
  /** Host folders are seen through WSL's /mnt/<drive>/ mounts. */
  pathStyle: "wsl";
}

export function engineConfig(port: number, tlsDir: string, join: (...p: string[]) => string): EngineConfig {
  return {
    host: "127.0.0.1",
    port,
    tls: { ca: join(tlsDir, "ca.pem"), cert: join(tlsDir, "cert.pem"), key: join(tlsDir, "key.pem") },
    image: SANDBOX_IMAGE,
    network: SANDBOX_NETWORK,
    pathStyle: "wsl",
  };
}

export type SandboxState =
  | "unsupported"        // not Windows / not x64
  | "wsl-missing"        // WSL 2 is not turned on
  | "not-installed"      // WSL is there, the sandbox distro is not (or is out of date)
  | "stopped"            // installed, engine not running
  | "running";           // engine answering over mutual TLS

export interface SandboxStatus {
  state: SandboxState;
  detail: string;
}

export interface SandboxSetupResult {
  status: "ok" | "restart-required" | "unsupported" | "error";
  message?: string;
}

/** True when `names` (from `wsl --list --quiet`) includes the sandbox distro. */
export function hasSandboxDistro(names: string[] | null): boolean {
  return !!names?.some((n) => n.trim().toLowerCase() === SANDBOX_DISTRO);
}
