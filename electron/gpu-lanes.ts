/** Device-pinned Ollama containers for machines with multiple NVIDIA GPUs.
 *
 * This module never starts services by itself. The Electron main process calls
 * `start` only after an explicit user action, and the Docker arguments constrain
 * the container at the daemon boundary by stable GPU UUID, or by the exact
 * discovered device set for a combined placement. Placements share downloads;
 * legacy containers and model volumes remain available for rollback.
 */
import { parseNvidiaSmiCsv, type LocalGpu } from "./local-llm";
import { dockerHostFreeBytes } from "./docker-storage";

export const DEFAULT_OLLAMA_LANE_IMAGE = "ollama/ollama:latest";
const CONTAINER_LABEL = "com.memex.gpu-lane";
const UUID_LABEL = "com.memex.gpu-lane.uuid";
const APP_LABEL = "com.memex.managed-by";
const APP_LABEL_VALUE = "memex-desktop";
const OLLAMA_CONTAINER_PORT = 11434;
export const SHARED_OLLAMA_VOLUME = "memex-ollama-models-shared";
export const ALL_GPUS = "all";

/** Progress of the image download that precedes a first lane start. */
export interface GpuLaneProgress {
  phase: "pulling" | "importing";
  /** Ready-to-show sentence, e.g. "Downloading Ollama image… 1.2 GB / 4.8 GB". */
  text: string;
  layersDone: number;
  layersTotal: number;
  bytesDone?: number;
  bytesTotal?: number;
}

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
  gpuUuids?: string[];
  sharedModels?: boolean;
  error?: string;
  /** Set while this lane's image is being downloaded by a start in progress. */
  progress?: GpuLaneProgress;
}

export interface ManagedGpuLaneOptions {
  hostFreeBytes?: () => Promise<number>;
  run(command: string, args: string[], timeoutMs?: number): Promise<string>;
  /** Like `run`, but reports stdout/stderr text as it arrives (used for `docker pull`).
   * Without it a pull still happens, just without progress. */
  runStreaming?(command: string, args: string[], onOutput: (text: string) => void, timeoutMs?: number): Promise<void>;
  /** Where the recreate-from-volume warning goes; defaults to console.warn (the main log). */
  warn?: (message: string) => void;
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
  if (uuid !== ALL_GPUS && !/^GPU-[0-9a-f-]{20,}$/i.test(uuid)) throw new Error("A stable NVIDIA GPU UUID is required to create a pinned lane");
  const suffix = uuid === ALL_GPUS ? ALL_GPUS : laneSuffix(uuid);
  return {
    engineId: `ollama-gpu-${suffix}`,
    containerName: `memex-ollama-gpu-${suffix}-shared`,
    volumeName: SHARED_OLLAMA_VOLUME,
  };
}

/** Argument vector for a new container; arguments are passed to execFile, never a shell. */
export function buildManagedGpuLaneArgs(input: {
  uuid: string;
  containerName: string;
  volumeName: string;
  image?: string;
  gpuUuids?: string[];
}): string[] {
  const uuids = input.uuid === ALL_GPUS ? input.gpuUuids ?? [] : [input.uuid];
  if (!uuids.length || uuids.some((uuid) => !/^GPU-[0-9a-f-]{20,}$/i.test(uuid)) || new Set(uuids).size !== uuids.length) throw new Error("Invalid NVIDIA GPU UUID selection");
  const devices = uuids.join(",");
  const image = (input.image ?? DEFAULT_OLLAMA_LANE_IMAGE).trim();
  if (!image || /[\s\r\n]/.test(image)) throw new Error("Invalid Ollama lane image");
  return [
    "run", "-d", "--pull=missing",
    "--name", input.containerName,
    "--label", `${CONTAINER_LABEL}=true`,
    "--label", `${UUID_LABEL}=${input.uuid}`,
    "--label", `${APP_LABEL}=${APP_LABEL_VALUE}`,
    "--gpus", uuids.length > 1 ? `"device=${devices}"` : `device=${devices}`,
    "--env", `NVIDIA_VISIBLE_DEVICES=${devices}`,
    "--env", `CUDA_VISIBLE_DEVICES=${devices}`,
    "--env", "OLLAMA_HOST=0.0.0.0:11434",
    "--env", "OLLAMA_NOPRUNE=true",
    "--env", "OLLAMA_MAX_LOADED_MODELS=1",
    "--env", "OLLAMA_NUM_PARALLEL=1",
    "--publish", `127.0.0.1::${OLLAMA_CONTAINER_PORT}`,
    "--volume", `${input.volumeName}:/root/.ollama`,
    image,
  ];
}

const UNIT_BYTES: Record<string, number> = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, TIB: 1024 ** 4 };

function toBytes(value: string, unit: string): number {
  return Number(value) * (UNIT_BYTES[unit.toUpperCase()] ?? 1);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
}

/** Incremental parser for `docker pull` output.
 *
 * Docker prints `<layer>: Downloading [==>  ] 12MB/45MB` only when attached to a
 * terminal; piped output carries just status lines (`Pulling fs layer`,
 * `Download complete`, `Pull complete`). Bytes are reported when present, and the
 * layer count always is, so there is something honest to show either way.
 */
export function createPullProgressParser(label = "Ollama image"): { push(chunk: string): GpuLaneProgress; snapshot(): GpuLaneProgress } {
  const layers = new Map<string, { done: boolean; cur?: number; total?: number }>();
  let pending = "";
  const snapshot = (): GpuLaneProgress => {
    let layersDone = 0, bytesDone = 0, bytesTotal = 0, haveBytes = false;
    for (const layer of layers.values()) {
      if (layer.done) layersDone++;
      if (layer.total !== undefined) {
        haveBytes = true;
        bytesTotal += layer.total;
        bytesDone += layer.done ? layer.total : Math.min(layer.cur ?? 0, layer.total);
      }
    }
    const layersTotal = layers.size;
    const detail = haveBytes && bytesTotal > 0
      ? `${formatBytes(bytesDone)} / ${formatBytes(bytesTotal)}`
      : layersTotal > 0 ? `layer ${layersDone} / ${layersTotal}` : "starting";
    return {
      phase: "pulling", text: `Downloading ${label}… ${detail}`, layersDone, layersTotal,
      ...(haveBytes && bytesTotal > 0 ? { bytesDone, bytesTotal } : {}),
    };
  };
  const line = (raw: string) => {
    const match = /^\s*([0-9a-f]{6,64}):\s*(.*)$/i.exec(raw);
    if (!match) return;
    const id = match[1]!, status = match[2]!;
    const layer = layers.get(id) ?? { done: false };
    layers.set(id, layer);
    const bytes = /([\d.]+)\s*([kMGT]i?B|B)\s*\/\s*([\d.]+)\s*([kMGT]i?B|B)/.exec(status);
    if (bytes) { layer.cur = toBytes(bytes[1]!, bytes[2]!); layer.total = toBytes(bytes[3]!, bytes[4]!); }
    if (/^(Pull complete|Already exists)/i.test(status)) layer.done = true;
  };
  return {
    push(chunk: string) {
      pending += chunk;
      const parts = pending.split(/[\r\n]+/);
      pending = parts.pop() ?? "";
      for (const part of parts) line(part);
      return snapshot();
    },
    snapshot,
  };
}

type DockerInspect = {
  Config?: { Labels?: Record<string, string> | null };
  State?: { Running?: boolean };
  HostConfig?: { DeviceRequests?: Array<{ Driver?: string; DeviceIDs?: string[] | null; Count?: number; Capabilities?: string[][] | null }> | null };
  Mounts?: Array<{ Type?: string; Name?: string; Destination?: string }>;
  NetworkSettings?: { Ports?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null> };
};

function parseInspect(stdout: string): DockerInspect {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { throw new Error("Docker returned invalid container inspection data"); }
  const value = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!value || typeof value !== "object") throw new Error("Docker returned no container inspection data");
  return value as DockerInspect;
}

function requireSharedModels(inspect: DockerInspect): void {
  if (!inspect.Mounts?.some((mount) => mount.Type === "volume" && mount.Name === SHARED_OLLAMA_VOLUME && mount.Destination === "/root/.ollama")) {
    throw new Error("The placement does not mount the shared model library; it was left untouched");
  }
}

export function inspectManagedGpuLane(stdout: string, expectedUuid: string, expectedUuids?: string[]): {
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
      || (expectedUuid === ALL_GPUS
        ? !expectedUuids?.length || ids.length !== expectedUuids.length || !expectedUuids.every((uuid) => ids.some((id) => id.toLowerCase() === uuid.toLowerCase()))
        : ids.length !== 1 || ids[0]?.toLowerCase() !== expectedUuid.toLowerCase())) {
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
  private readonly progress = new Map<string, GpuLaneProgress>();
  private readonly starting = new Set<string>();
  private libraryImport?: Promise<void>;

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
    const allUuids = devices.map((gpu) => gpuUuidFromInventoryId(gpu.id)!);
    if (devices.length > 1) devices.push({
      ...devices[0]!, id: `nvidia:${ALL_GPUS}`, name: devices.length === 2 ? "Both GPUs (automatic)" : "All GPUs (automatic)",
      vramGb: devices.reduce((sum, gpu) => sum + gpu.vramGb, 0),
      memoryUsedGb: devices.every((gpu) => gpu.memoryUsedGb !== undefined) ? devices.reduce((sum, gpu) => sum + gpu.memoryUsedGb!, 0) : undefined,
      utilizationPercent: undefined,
    });
    return Promise.all(devices.map(async (gpu) => {
      const uuid = gpu.id === `nvidia:${ALL_GPUS}` ? ALL_GPUS : gpuUuidFromInventoryId(gpu.id)!;
      const identity = managedGpuLaneIdentity(uuid);
      const telemetry = {
        vramGb: gpu.vramGb,
        sharedModels: true,
        ...(uuid === ALL_GPUS ? { gpuUuids: allUuids } : {}),
        ...(this.progress.has(uuid.toLowerCase()) ? { progress: this.progress.get(uuid.toLowerCase())! } : {}),
        ...(gpu.memoryUsedGb !== undefined ? { memoryUsedGb: gpu.memoryUsedGb } : {}),
        ...(gpu.utilizationPercent !== undefined ? { utilizationPercent: gpu.utilizationPercent } : {}),
      };
      try {
        const inspected = parseInspect(await this.options.run("docker", ["container", "inspect", identity.containerName], 10_000));
        const verified = inspectManagedGpuLane(JSON.stringify(inspected), uuid, allUuids);
        requireSharedModels(inspected);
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
    const key = uuid.toLowerCase();
    if (this.starting.has(key)) throw new Error("This GPU lane is already starting");
    this.starting.add(key);
    try {
      return await this.startInner(uuid);
    } finally {
      this.starting.delete(key);
      this.progress.delete(key);
    }
  }

  /** Download the Ollama image first when Docker does not have it, so the long
   * transfer is visible instead of hiding inside `docker run`. */
  private async ensureImage(uuid: string): Promise<void> {
    try {
      await this.options.run("docker", ["image", "inspect", this.image], 10_000);
      return;
    } catch { /* missing (or unreadable): pull it */ }
    const key = uuid.toLowerCase();
    const parser = createPullProgressParser();
    this.progress.set(key, parser.snapshot());
    const pullArgs = ["pull", this.image];
    if (this.options.runStreaming) {
      await this.options.runStreaming("docker", pullArgs, (text) => { this.progress.set(key, parser.push(text)); }, 30 * 60_000);
    } else {
      await this.options.run("docker", pullArgs, 30 * 60_000);
    }
  }

  /**
   * Startup recovery: a lane the user started before (its uuid is in the saved
   * routing config) whose container is gone but whose model volume survived is
   * recreated from that volume. Lanes with no volume were never started here (or
   * were deleted on purpose) and are left alone, as are lanes whose container
   * still exists in any state.
   */
  async recoverMissing(uuids: string[]): Promise<GpuLane[]> {
    const recovered: GpuLane[] = [];
    if (this.platform !== "win32" && this.platform !== "linux") return recovered;
    const warn = this.options.warn ?? ((message: string) => console.warn(message));
    for (const uuid of uuids) {
      let identity: ReturnType<typeof managedGpuLaneIdentity>;
      try { identity = managedGpuLaneIdentity(uuid); } catch { continue; }
      try {
        try {
          await this.options.run("docker", ["container", "inspect", identity.containerName], 10_000);
          continue; // the container exists; nothing to recover
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/no such (?:object|container)|not found/i.test(message)) continue; // daemon down etc.: do not guess
        }
        try {
          await this.options.run("docker", ["volume", "inspect", identity.volumeName], 10_000);
        } catch { continue; } // no surviving volume: nothing to recover from
        warn(`[gpu-lanes] lane container was missing; recreated from volume (${identity.containerName}, ${identity.volumeName})`);
        recovered.push(await this.start(uuid));
      } catch (error) {
        warn(`[gpu-lanes] could not recreate lane ${identity.containerName} from its volume: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return recovered;
  }

  private async startInner(uuid: string): Promise<GpuLane> {
    if (this.platform !== "win32" && this.platform !== "linux") throw new Error("Managed NVIDIA Ollama lanes are supported on Windows and Linux only");
    const devices = discoverNvidiaDevices(await this.options.run("nvidia-smi", [
      "--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu",
      "--format=csv,noheader,nounits",
    ], 5000));
    const allUuids = devices.map((candidate) => gpuUuidFromInventoryId(candidate.id)!);
    const gpu = uuid === ALL_GPUS && devices.length > 1
      ? { ...devices[0]!, name: devices.length === 2 ? "Both GPUs (automatic)" : "All GPUs (automatic)", vramGb: devices.reduce((sum, candidate) => sum + candidate.vramGb, 0), memoryUsedGb: undefined, utilizationPercent: undefined }
      : devices.find((candidate) => gpuUuidFromInventoryId(candidate.id)?.toLowerCase() === uuid.toLowerCase());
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
      const verified = inspectManagedGpuLane(inspectText, uuid, allUuids);
      requireSharedModels(parseInspect(inspectText));
      if (!verified.running) await this.options.run("docker", ["container", "start", identity.containerName], 30_000);
    } else {
      await this.ensureImage(uuid);
      this.progress.set(uuid.toLowerCase(), { phase: "importing", text: "Preparing shared model library from existing downloads…", layersDone: 0, layersTotal: 0 });
      await this.prepareSharedModels();
      await this.options.run("docker", buildManagedGpuLaneArgs({
        uuid, gpuUuids: allUuids, containerName: identity.containerName, volumeName: identity.volumeName, image: this.image,
      }), 20 * 60_000);
    }

    const inspectedText = await this.options.run("docker", ["container", "inspect", identity.containerName], 10_000);
    const verified = inspectManagedGpuLane(inspectedText, uuid, allUuids);
    requireSharedModels(parseInspect(inspectedText));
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
            sharedModels: true,
            ...(uuid === ALL_GPUS ? { gpuUuids: allUuids } : {}),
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
    inspectManagedGpuLane(inspect, uuid, uuid === ALL_GPUS ? parseInspect(inspect).HostConfig?.DeviceRequests?.[0]?.DeviceIDs ?? [] : undefined);
    await this.options.run("docker", ["container", "stop", "--time", "10", identity.containerName], 30_000);
  }

  /** Copy legacy libraries without overwriting shared models or deleting sources.
   * A failed import prevents starting the new service rather than exposing a
   * half-imported catalogue. Legacy containers and volumes remain a rollback. */
  private async prepareSharedModels(): Promise<void> {
    if (!this.libraryImport) this.libraryImport = this.importLegacyModels().catch((error) => { this.libraryImport = undefined; throw error; });
    return this.libraryImport;
  }

  private async importLegacyModels(): Promise<void> {
    await this.options.run("docker", ["volume", "create", SHARED_OLLAMA_VOLUME], 30_000);
    const output = await this.options.run("docker", ["volume", "ls", "--filter", "name=memex-ollama-models-", "--format", "{{.Name}}"], 10_000);
    const volumes = output.split(/\r?\n/).map((line) => line.trim()).filter((name) => /^memex-ollama-models-[a-f0-9]{32}$/.test(name));
    if (volumes.length) {
      let bytesToCopy = 0;
      for (const volume of volumes) {
        const sizeText = await this.options.run("docker", ["run", "--rm", "--network", "none", "--entrypoint", "/bin/sh",
          "--volume", `${volume}:/source:ro`, this.image, "-c", "if [ -d /source/models ]; then du -sb /source/models; else echo 0; fi"], 60_000);
        const bytes = Number(sizeText.trim().split(/\s+/)[0]);
        if (!Number.isFinite(bytes) || bytes < 0) throw new Error("Could not measure existing model storage; migration was not started");
        bytesToCopy += bytes;
      }
      const available = await (this.options.hostFreeBytes?.() ?? dockerHostFreeBytes(this.platform));
      const reserve = 5 * 1024 ** 3;
      if (!Number.isFinite(available) || available < bytesToCopy + reserve) {
        throw new Error(`Shared-model migration needs up to ${(bytesToCopy / 1024 ** 3).toFixed(1)} GB plus 5 GB free on Docker's backing drive. Available: ${(available / 1024 ** 3).toFixed(1)} GB. Existing libraries were left untouched.`);
      }
    }
    for (const volume of volumes) {
      await this.options.run("docker", ["run", "--rm", "--network", "none", "--entrypoint", "/bin/sh",
        "--volume", `${volume}:/source:ro`, "--volume", `${SHARED_OLLAMA_VOLUME}:/library`, this.image,
        "-c", "set -e; mkdir -p /library/models; if [ -d /source/models ]; then cp -an /source/models/. /library/models/; fi"], 30 * 60_000);
    }
  }
}
