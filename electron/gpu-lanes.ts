/** Device-pinned Ollama containers for machines with multiple NVIDIA GPUs.
 *
 * This module never starts services by itself. The Electron main process calls
 * `start` only after an explicit user action, and the Docker arguments constrain
 * the container at the daemon boundary by stable GPU UUID. Existing Ollama
 * containers are never reused or modified.
 */
import { parseNvidiaSmiCsv, type LocalGpu } from "./local-llm";

export const DEFAULT_OLLAMA_LANE_IMAGE = "ollama/ollama:latest";
const CONTAINER_LABEL = "com.memex.gpu-lane";
const UUID_LABEL = "com.memex.gpu-lane.uuid";
const APP_LABEL = "com.memex.managed-by";
const APP_LABEL_VALUE = "memex-desktop";
const OLLAMA_CONTAINER_PORT = 11434;

export interface GpuLane {
  gpuUuid: string;
  gpuName: string;
  vramGb: number;
  memoryUsedGb?: number;
  utilizationPercent?: number;
  engineId: string;
  containerName: string;
  state: "available" | "running" | "stopped" | "unavailable";
  baseUrl?: string;
  /** Present only after Docker inspect proves this container is pinned to gpuUuid. */
  enforcedGpuUuid?: string;
  error?: string;
}

export interface ManagedGpuLaneOptions {
  run(command: string, args: string[], timeoutMs?: number): Promise<string>;
  fetchFn?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  image?: string;
  platform?: NodeJS.Platform;
}

export function gpuUuidFromInventoryId(id: string | undefined): string | null {
  if (!id?.startsWith("nvidia:GPU-")) return null;
  const uuid = id.slice("nvidia:".length);
  return /^GPU-[0-9a-f-]{20,}$/i.test(uuid) ? uuid : null;
}

function laneSuffix(uuid: string): string {
  return uuid.slice("GPU-".length).replace(/-/g, "").toLowerCase();
}

export function managedGpuLaneIdentity(uuid: string): { engineId: string; containerName: string; volumeName: string } {
  if (!/^GPU-[0-9a-f-]{20,}$/i.test(uuid)) throw new Error("A stable NVIDIA GPU UUID is required to create a pinned lane");
  const suffix = laneSuffix(uuid);
  return {
    engineId: `ollama-gpu-${suffix}`,
    containerName: `memex-ollama-gpu-${suffix}`,
    volumeName: `memex-ollama-models-${suffix}`,
  };
}

/** Argument vector for a new container; arguments are passed to execFile, never a shell. */
export function buildManagedGpuLaneArgs(input: {
  uuid: string;
  containerName: string;
  volumeName: string;
  image?: string;
}): string[] {
  if (!/^GPU-[0-9a-f-]{20,}$/i.test(input.uuid)) throw new Error("Invalid NVIDIA GPU UUID");
  const image = (input.image ?? DEFAULT_OLLAMA_LANE_IMAGE).trim();
  if (!image || /[\s\r\n]/.test(image)) throw new Error("Invalid Ollama lane image");
  return [
    "run", "-d", "--pull=missing",
    "--name", input.containerName,
    "--label", `${CONTAINER_LABEL}=true`,
    "--label", `${UUID_LABEL}=${input.uuid}`,
    "--label", `${APP_LABEL}=${APP_LABEL_VALUE}`,
    "--gpus", `device=${input.uuid}`,
    "--env", `NVIDIA_VISIBLE_DEVICES=${input.uuid}`,
    "--env", `CUDA_VISIBLE_DEVICES=${input.uuid}`,
    "--env", "OLLAMA_HOST=0.0.0.0:11434",
    "--publish", `127.0.0.1::${OLLAMA_CONTAINER_PORT}`,
    "--volume", `${input.volumeName}:/root/.ollama`,
    image,
  ];
}

type DockerInspect = {
  Config?: { Labels?: Record<string, string> | null };
  State?: { Running?: boolean };
  HostConfig?: { DeviceRequests?: Array<{ Driver?: string; DeviceIDs?: string[] | null; Count?: number; Capabilities?: string[][] | null }> | null };
  NetworkSettings?: { Ports?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null> };
};

function parseInspect(stdout: string): DockerInspect {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { throw new Error("Docker returned invalid container inspection data"); }
  const value = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!value || typeof value !== "object") throw new Error("Docker returned no container inspection data");
  return value as DockerInspect;
}

export function inspectManagedGpuLane(stdout: string, expectedUuid: string): {
  running: boolean;
  hostPort: number | null;
  enforcedGpuUuid: string;
} {
  const inspect = parseInspect(stdout);
  const labels = inspect.Config?.Labels ?? {};
  if (labels[CONTAINER_LABEL] !== "true" || labels[APP_LABEL] !== APP_LABEL_VALUE) {
    throw new Error("A container with this lane name exists but is not managed by Memex; it was left untouched");
  }
  const labelUuid = labels[UUID_LABEL];
  const requests = inspect.HostConfig?.DeviceRequests ?? [];
  const ids = requests.flatMap((request) => request.DeviceIDs ?? []);
  const gpuCapability = requests[0]?.Capabilities?.some((group) => group.includes("gpu")) === true;
  const driver = requests[0]?.Driver ?? "";
  if (labelUuid?.toLowerCase() !== expectedUuid.toLowerCase()
      || requests.length !== 1 || (driver !== "" && driver !== "nvidia") || !gpuCapability || requests[0]?.Count === -1
      || ids.length !== 1 || ids[0]?.toLowerCase() !== expectedUuid.toLowerCase()) {
    throw new Error(`Docker lane is not pinned exclusively to ${expectedUuid}; refusing to use it`);
  }
  const bindings = inspect.NetworkSettings?.Ports?.[`${OLLAMA_CONTAINER_PORT}/tcp`] ?? [];
  const hostPort = bindings.length === 1 && bindings[0]?.HostIp === "127.0.0.1"
    ? Number(bindings[0].HostPort)
    : NaN;
  return {
    running: inspect.State?.Running === true,
    hostPort: Number.isInteger(hostPort) && hostPort > 0 && hostPort <= 65535 ? hostPort : null,
    enforcedGpuUuid: expectedUuid,
  };
}

export function discoverNvidiaDevices(stdout: string): LocalGpu[] {
  return parseNvidiaSmiCsv(stdout).filter((gpu) => gpu.selectionSupported === true && !!gpuUuidFromInventoryId(gpu.id));
}

export class ManagedGpuLaneManager {
  private readonly fetchFn: typeof fetch;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly image: string;
  private readonly platform: NodeJS.Platform;

  constructor(private readonly options: ManagedGpuLaneOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.image = options.image ?? DEFAULT_OLLAMA_LANE_IMAGE;
    this.platform = options.platform ?? process.platform;
  }

  async list(): Promise<GpuLane[]> {
    if (this.platform !== "win32" && this.platform !== "linux") return [];
    const inventoryText = await this.options.run("nvidia-smi", [
      "--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu",
      "--format=csv,noheader,nounits",
    ], 5000);
    const devices = discoverNvidiaDevices(inventoryText);
    return Promise.all(devices.map(async (gpu) => {
      const uuid = gpuUuidFromInventoryId(gpu.id)!;
      const identity = managedGpuLaneIdentity(uuid);
      const telemetry = {
        vramGb: gpu.vramGb,
        ...(gpu.memoryUsedGb !== undefined ? { memoryUsedGb: gpu.memoryUsedGb } : {}),
        ...(gpu.utilizationPercent !== undefined ? { utilizationPercent: gpu.utilizationPercent } : {}),
      };
      try {
        const inspected = parseInspect(await this.options.run("docker", ["container", "inspect", identity.containerName], 10_000));
        const verified = inspectManagedGpuLane(JSON.stringify(inspected), uuid);
        if (verified.running && !verified.hostPort) {
          return { gpuUuid: uuid, gpuName: gpu.name, ...telemetry, ...identity, state: "running", enforcedGpuUuid: verified.enforcedGpuUuid, error: "The managed container has no loopback Ollama port mapping" } satisfies GpuLane;
        }
        if (verified.running && verified.hostPort) {
          try {
            const response = await this.fetchFn(`http://127.0.0.1:${verified.hostPort}/api/version`, { signal: AbortSignal.timeout(1500) });
            if (!response.ok) throw new Error(`Ollama responded with HTTP ${response.status}`);
          } catch (error) {
            return { gpuUuid: uuid, gpuName: gpu.name, ...telemetry, ...identity, state: "running", baseUrl: `http://127.0.0.1:${verified.hostPort}`, enforcedGpuUuid: verified.enforcedGpuUuid, error: error instanceof Error ? error.message : "Ollama is not reachable" } satisfies GpuLane;
          }
        }
        return {
          gpuUuid: uuid, gpuName: gpu.name, ...telemetry, ...identity,
          state: verified.running ? "running" : "stopped",
          ...(verified.hostPort ? { baseUrl: `http://127.0.0.1:${verified.hostPort}` } : {}),
          enforcedGpuUuid: verified.enforcedGpuUuid,
        } satisfies GpuLane;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not inspect GPU lane";
        // Docker reports a never-created name as "No such container" on
        // current daemons and "No such object" on older API paths. Both mean
        // this GPU has an available lane, not that the lane is unusable.
        if (/no such (?:object|container)|not found/i.test(message)) {
          return { gpuUuid: uuid, gpuName: gpu.name, ...telemetry, ...identity, state: "available" } satisfies GpuLane;
        }
        return { gpuUuid: uuid, gpuName: gpu.name, ...telemetry, ...identity, state: "unavailable", error: message } satisfies GpuLane;
      }
    }));
  }

  async start(uuid: string): Promise<GpuLane> {
    if (this.platform !== "win32" && this.platform !== "linux") throw new Error("Managed NVIDIA Ollama lanes are supported on Windows and Linux only");
    const devices = discoverNvidiaDevices(await this.options.run("nvidia-smi", [
      "--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu",
      "--format=csv,noheader,nounits",
    ], 5000));
    const gpu = devices.find((candidate) => gpuUuidFromInventoryId(candidate.id)?.toLowerCase() === uuid.toLowerCase());
    if (!gpu) throw new Error(`GPU ${uuid} is not present in the current NVIDIA inventory`);
    const identity = managedGpuLaneIdentity(uuid);
    let inspectText: string | null = null;
    try {
      inspectText = await this.options.run("docker", ["container", "inspect", identity.containerName], 10_000);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/no such object|no such container|not found/i.test(message)) {
        throw new Error(`Could not inspect Docker before starting the GPU lane: ${message}`);
      }
    }
    if (inspectText !== null) {
      const verified = inspectManagedGpuLane(inspectText, uuid);
      if (!verified.running) await this.options.run("docker", ["container", "start", identity.containerName], 30_000);
    } else {
      await this.options.run("docker", ["volume", "create", identity.volumeName], 30_000);
      await this.options.run("docker", buildManagedGpuLaneArgs({
        uuid, containerName: identity.containerName, volumeName: identity.volumeName, image: this.image,
      }), 20 * 60_000);
    }

    const inspectedText = await this.options.run("docker", ["container", "inspect", identity.containerName], 10_000);
    const verified = inspectManagedGpuLane(inspectedText, uuid);
    if (!verified.running || !verified.hostPort) throw new Error("The pinned Ollama container started without a usable loopback port mapping");
    const baseUrl = `http://127.0.0.1:${verified.hostPort}`;
    const deadline = Date.now() + 120_000;
    let lastError = "Ollama did not become ready";
    while (Date.now() < deadline) {
      try {
        const response = await this.fetchFn(`${baseUrl}/api/version`, { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          return {
            gpuUuid: uuid, gpuName: gpu.name, vramGb: gpu.vramGb,
            ...(gpu.memoryUsedGb !== undefined ? { memoryUsedGb: gpu.memoryUsedGb } : {}),
            ...(gpu.utilizationPercent !== undefined ? { utilizationPercent: gpu.utilizationPercent } : {}),
            ...identity, state: "running", baseUrl,
            enforcedGpuUuid: verified.enforcedGpuUuid,
          };
        }
        lastError = `Ollama responded with HTTP ${response.status}`;
      } catch (error) {
        lastError = error instanceof Error ? error.message : lastError;
      }
      await this.wait(1500);
    }
    throw new Error(`The GPU-pinned Ollama lane did not become ready at ${baseUrl}: ${lastError}`);
  }

  async stop(uuid: string): Promise<void> {
    const identity = managedGpuLaneIdentity(uuid);
    const inspect = await this.options.run("docker", ["container", "inspect", identity.containerName], 10_000);
    inspectManagedGpuLane(inspect, uuid);
    await this.options.run("docker", ["container", "stop", "--time", "10", identity.containerName], 30_000);
  }
}
