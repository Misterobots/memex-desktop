/** Qualifies a staged offline native runtime without touching Electron user data. */
import { execFileSync } from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { provisionRuntime } from "../electron/runtime-provisioner";
import { nodeProvisionDeps } from "../electron/runtime-provisioner-node";

const root = mkdtempSync(join(tmpdir(), "memex-native-runtime-"));
const payload = join(process.cwd(), "runtime", "native");

async function main() {
  try {
    const result = await provisionRuntime(join(payload, "manifest.json"), payload, join(root, "runtime"), nodeProvisionDeps());
    if (result.state !== "ready") throw new Error(result.error);
    // Match the harness launch path: local packages must not shadow grpcio
    // or other dependencies when the agents directory comes first.
    const output = execFileSync(result.python, ["-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import fastapi, chromadb, mempalace, onnxruntime; from grpc import ChannelCredentials; print('native runtime imports OK')", join(process.cwd(), "runtime", "agents")], { encoding: "utf8", windowsHide: true });
    console.log(`${result.reused ? "reused" : "provisioned"}: ${result.python}`);
    console.log(output.trim());
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

void main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
