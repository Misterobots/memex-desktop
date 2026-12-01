import { describe, expect, it, vi } from "vitest";
vi.mock("os", () => ({ totalmem: () => 32 * 1024 ** 3 }));
vi.mock("child_process", () => ({ execFile: vi.fn() }));
vi.mock("util", () => ({ promisify: () => async () => ({ stdout: "" }) }));
import {
  buildManagedGpuLaneArgs,
  discoverNvidiaDevices,
  gpuUuidFromInventoryId,
  inspectManagedGpuLane,
  managedGpuLaneIdentity,
  ManagedGpuLaneManager,
  createPullProgressParser,
  SHARED_OLLAMA_VOLUME,
  ALL_GPUS,
} from "../gpu-lanes";

const GPU_A = "GPU-0236956d-3c81-9ccd-d1f5-c12e0745366e";
const GPU_B = "GPU-b23f2137-ee9f-b8db-84fa-cdb6425d473e";
const inventory = `0, ${GPU_A}, NVIDIA GeForce RTX 5060 Ti, 16311, 128, 0\n1, ${GPU_B}, NVIDIA GeForce RTX 5060 Ti, 16311, 1581, 14\n`;

function inspect(uuid: string, running = true, hostPort = "49153") {
  return JSON.stringify([{
    Config: { Labels: {
      "com.memex.gpu-lane": "true",
      "com.memex.gpu-lane.uuid": uuid,
      "com.memex.managed-by": "memex-desktop",
    } },
    State: { Running: running },
    Mounts: [{ Type: "volume", Name: SHARED_OLLAMA_VOLUME, Destination: "/root/.ollama" }],
    HostConfig: { DeviceRequests: [{ Driver: "nvidia", Count: 0, DeviceIDs: [uuid], Capabilities: [["gpu"]] }] },
    NetworkSettings: { Ports: { "11434/tcp": [{ HostIp: "127.0.0.1", HostPort: hostPort }] } },
  }]);
}

describe("managed Ollama GPU lanes", () => {
  it("exposes exactly the requested devices for the combined placement", () => {
    const identity = managedGpuLaneIdentity(ALL_GPUS);
    const args = buildManagedGpuLaneArgs({ uuid: ALL_GPUS, gpuUuids: [GPU_A, GPU_B], ...identity });
    expect(args).toContain(`"device=${GPU_A},${GPU_B}"`);
    expect(args).toContain(`${SHARED_OLLAMA_VOLUME}:/root/.ollama`);
    expect(args).not.toContain("--gpus all");
    const data = JSON.parse(inspect(ALL_GPUS));
    data[0].HostConfig.DeviceRequests[0].DeviceIDs = [GPU_A, GPU_B];
    expect(inspectManagedGpuLane(JSON.stringify(data), ALL_GPUS, [GPU_A, GPU_B]).hostPort).toBe(49153);
    expect(() => inspectManagedGpuLane(JSON.stringify(data), ALL_GPUS, [GPU_A])).toThrow(/not pinned/);
    expect(() => buildManagedGpuLaneArgs({ uuid: ALL_GPUS, ...identity })).toThrow(/UUID/);
  });

  it("imports existing model volumes read-only without another model download", async () => {
    const legacy = `memex-ollama-models-${GPU_A.slice(4).replace(/-/g, "")}`;
    let created = false;
    const run = vi.fn(async (command: string, args: string[]) => {
      if (command === "nvidia-smi") return inventory;
      if (args[0] === "volume" && args[1] === "ls") return `${legacy}\n${SHARED_OLLAMA_VOLUME}\nforeign-volume`;
      if (args.some((arg) => arg.includes("du -sb"))) return "100 /source/models";
      if (args[0] === "container" && args[1] === "inspect") {
        if (!created) throw new Error("No such container");
        return inspect(GPU_A);
      }
      if (args[0] === "run" && args.includes("-d")) created = true;
      return "ok";
    });
    await new ManagedGpuLaneManager({ run, hostFreeBytes: async () => 100e9, platform: "win32", fetchFn: vi.fn(async () => new Response("{}")) }).start(GPU_A);
    const copy = run.mock.calls.find(([, args]) => args.includes(`${legacy}:/source:ro`) && args.includes(`${SHARED_OLLAMA_VOLUME}:/library`))![1];
    expect(copy).toContain("none");
    expect(copy).toContain(`${SHARED_OLLAMA_VOLUME}:/library`);
    expect(copy.join(" ")).toContain("cp -an");
    expect(run.mock.calls.some(([, args]) => args[0] === "rm" || args[0] === "pull")).toBe(false);
  });

  it("keeps lane identities stable and distinct by GPU UUID", () => {
    expect(managedGpuLaneIdentity(GPU_A)).toEqual(managedGpuLaneIdentity(GPU_A));
    expect(managedGpuLaneIdentity(GPU_A).engineId).not.toBe(managedGpuLaneIdentity(GPU_B).engineId);
    expect(gpuUuidFromInventoryId(`nvidia:${GPU_A}`)).toBe(GPU_A);
    expect(gpuUuidFromInventoryId("wmi:0")).toBeNull();
  });

  it("refuses a model migration before copying when the backing drive lacks headroom", async () => {
    const legacy = `memex-ollama-models-${GPU_A.slice(4).replace(/-/g, "")}`;
    const run = vi.fn(async (command: string, args: string[]) => {
      if (command === "nvidia-smi") return inventory;
      if (args[0] === "container") throw new Error("No such container");
      if (args[0] === "volume" && args[1] === "ls") return legacy;
      if (args.some((arg) => arg.includes("du -sb"))) return "20000000000 /source/models";
      return "ok";
    });
    const manager = new ManagedGpuLaneManager({ run, hostFreeBytes: async () => 1024 ** 3, platform: "win32" });
    await expect(manager.start(GPU_A)).rejects.toThrow(/backing drive/);
    expect(run.mock.calls.some(([, args]) => args.includes(`${SHARED_OLLAMA_VOLUME}:/library`))).toBe(false);
  });

  it("isolates compute by UUID while sharing one model library", () => {
    const identity = managedGpuLaneIdentity(GPU_A);
    const args = buildManagedGpuLaneArgs({ uuid: GPU_A, ...identity });
    expect(args).toContain(`device=${GPU_A}`);
    expect(args).toContain(`CUDA_VISIBLE_DEVICES=${GPU_A}`);
    expect(args).toContain(`NVIDIA_VISIBLE_DEVICES=${GPU_A}`);
    expect(args).toContain(`${identity.volumeName}:/root/.ollama`);
    expect(identity.volumeName).toBe(managedGpuLaneIdentity(GPU_B).volumeName);
    expect(args).toContain("OLLAMA_MAX_LOADED_MODELS=1");
    expect(args).not.toContain("all");
    expect(args).not.toContain(GPU_B);
    expect(args).toContain("127.0.0.1::11434");
    expect(() => buildManagedGpuLaneArgs({ uuid: "GPU-1", ...identity })).toThrow(/UUID/);
  });

  it("requires Docker labels and an inspect-confirmed device UUID before trusting a lane", () => {
    const state = inspectManagedGpuLane(inspect(GPU_A), GPU_A);
    expect(state).toEqual({ running: true, hostPort: 49153, enforcedGpuUuid: GPU_A });
    expect(() => inspectManagedGpuLane(inspect(GPU_B), GPU_A)).toThrow(/not pinned exclusively/);
    const nonMemex = JSON.parse(inspect(GPU_A));
    nonMemex[0].Config.Labels["com.memex.gpu-lane"] = undefined;
    expect(() => inspectManagedGpuLane(JSON.stringify(nonMemex), GPU_A)).toThrow(/not managed by Memex/);
    const nonLoopback = JSON.parse(inspect(GPU_A));
    nonLoopback[0].NetworkSettings.Ports["11434/tcp"][0].HostIp = "0.0.0.0";
    expect(inspectManagedGpuLane(JSON.stringify(nonLoopback), GPU_A).hostPort).toBeNull();
    const allGpus = JSON.parse(inspect(GPU_A));
    allGpus[0].HostConfig.DeviceRequests[0].Count = -1;
    expect(() => inspectManagedGpuLane(JSON.stringify(allGpus), GPU_A)).toThrow(/not pinned exclusively/);
  });

  it("accepts Docker's UUID-pinned inspect shape when the NVIDIA driver field is blank", () => {
    const dockerInspect = JSON.parse(inspect(GPU_A));
    dockerInspect[0].HostConfig.DeviceRequests[0].Driver = "";
    expect(inspectManagedGpuLane(JSON.stringify(dockerInspect), GPU_A)).toEqual({
      running: true,
      hostPort: 49153,
      enforcedGpuUuid: GPU_A,
    });

    dockerInspect[0].HostConfig.DeviceRequests[0].Capabilities = [["compute"]];
    expect(() => inspectManagedGpuLane(JSON.stringify(dockerInspect), GPU_A)).toThrow(/not pinned exclusively/);
  });

  it("discovers only UUID-addressable NVIDIA devices", () => {
    expect(discoverNvidiaDevices(inventory).map((gpu) => gpu.id)).toEqual([`nvidia:${GPU_A}`, `nvidia:${GPU_B}`]);
    expect(discoverNvidiaDevices("0, N/A, RTX, 16311, 0, 0\n")).toEqual([]);
  });

  it("reports a never-created Docker lane as available instead of disabling its start action", async () => {
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (_command === "nvidia-smi") return inventory;
      if (args[0] === "container" && args[1] === "inspect") {
        throw new Error(`Error response from daemon: No such container: ${args[2]}`);
      }
      return "ok";
    });
    const manager = new ManagedGpuLaneManager({ run, platform: "win32" });

    const lanes = await manager.list();

    expect(lanes).toHaveLength(3);
    expect(lanes.map((lane) => lane.state)).toEqual(["available", "available", "available"]);
    expect(lanes.every((lane) => lane.error === undefined)).toBe(true);
  });

  it("starts a fresh pinned container and waits for its API without touching another lane", async () => {
    const calls: string[][] = [];
    const name = managedGpuLaneIdentity(GPU_A).containerName;
    let created = false;
    const run = vi.fn(async (_command: string, args: string[]) => {
      calls.push(args);
      if (_command === "nvidia-smi") return inventory;
      if (args[0] === "container" && args[1] === "inspect" && args[2] === name) {
        if (!created) throw new Error(`Error: No such object: ${name}`);
        return inspect(GPU_A);
      }
      if (args[0] === "run") created = true;
      return "ok";
    });
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ version: "0.1.0" }), { status: 200 }));
    const manager = new ManagedGpuLaneManager({ run, fetchFn, platform: "win32" });
    const result = await manager.start(GPU_A);
    expect(result).toMatchObject({ state: "running", gpuUuid: GPU_A, enforcedGpuUuid: GPU_A, baseUrl: "http://127.0.0.1:49153" });
    expect(calls.some((args) => args[0] === "volume" && args[1] === "create")).toBe(true);
    const runArgs = calls.find((args) => args[0] === "run")!;
    expect(runArgs).toContain(`device=${GPU_A}`);
    expect(runArgs).not.toContain(GPU_B);
    expect(fetchFn).toHaveBeenCalledWith("http://127.0.0.1:49153/api/version", expect.any(Object));
  });

  it("does not create or start a lane when the Docker daemon cannot be inspected", async () => {
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (_command === "nvidia-smi") return inventory;
      if (args[0] === "container" && args[1] === "inspect") throw new Error("Cannot connect to the Docker daemon");
      return "ok";
    });
    const manager = new ManagedGpuLaneManager({ run, platform: "win32" });
    await expect(manager.start(GPU_A)).rejects.toThrow(/Could not inspect Docker/);
    expect(run).not.toHaveBeenCalledWith("docker", expect.arrayContaining(["run"]), expect.anything());
    expect(run).not.toHaveBeenCalledWith("docker", expect.arrayContaining(["volume"]), expect.anything());
  });

  it("refuses a same-name container pinned to a different UUID without replacing it", async () => {
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (_command === "nvidia-smi") return inventory;
      if (args[0] === "container" && args[1] === "inspect") return inspect(GPU_B);
      return "ok";
    });
    const manager = new ManagedGpuLaneManager({ run, platform: "win32" });
    await expect(manager.start(GPU_A)).rejects.toThrow(/not pinned exclusively/);
    expect(run).not.toHaveBeenCalledWith("docker", expect.arrayContaining(["run"]), expect.anything());
    expect(run).not.toHaveBeenCalledWith("docker", expect.arrayContaining(["container", "start"]), expect.anything());
  });

  it("stops only a managed container whose inspected UUID matches", async () => {
    const run = vi.fn(async (_command: string, args: string[]) => args[0] === "container" && args[1] === "inspect" ? inspect(GPU_A) : "ok");
    const manager = new ManagedGpuLaneManager({ run, platform: "win32" });
    await manager.stop(GPU_A);
    expect(run).toHaveBeenCalledWith("docker", ["container", "stop", "--time", "10", managedGpuLaneIdentity(GPU_A).containerName], 30_000);
    expect(run).not.toHaveBeenCalledWith("docker", expect.arrayContaining(["rm"]), expect.anything());
  });

  it("parses docker pull output into layer and byte progress", () => {
    const parser = createPullProgressParser();
    expect(parser.snapshot().text).toBe("Downloading Ollama image… starting");
    let p = parser.push("latest: Pulling from ollama/ollama\naaaaaa111111: Pulling fs layer\nbbbbbb222222: Pulling fs layer\nbbbbbb222222: Pull comp");
    expect(p).toMatchObject({ layersDone: 0, layersTotal: 2 });
    expect(p.text).toBe("Downloading Ollama image… layer 0 / 2");
    p = parser.push("lete\naaaaaa111111: Already exists\n");
    expect(p).toMatchObject({ layersDone: 2, layersTotal: 2 });
    // TTY-style output with byte counts, carriage-return separated.
    const tty = createPullProgressParser();
    p = tty.push("cccccc333333: Downloading [==>   ]  500MB/1GB\rdddddd444444: Downloading [=>    ]  1.5GB/3GB\r");
    expect(p.bytesDone).toBe(2e9);
    expect(p.bytesTotal).toBe(4e9);
    expect(p.text).toBe("Downloading Ollama image… 2.0 GB / 4.0 GB");
  });

  it("pulls a missing image first, exposing progress through list(), then runs the container", async () => {
    const calls: string[][] = [];
    const name = managedGpuLaneIdentity(GPU_A).containerName;
    let created = false;
    let release: () => void = () => undefined;
    const run = vi.fn(async (_command: string, args: string[]) => {
      calls.push(args);
      if (_command === "nvidia-smi") return inventory;
      if (args[0] === "image" && args[1] === "inspect") throw new Error("Error: No such image: ollama/ollama:latest");
      if (args[0] === "container" && args[1] === "inspect" && args[2] === name) {
        if (!created) throw new Error(`Error: No such object: ${name}`);
        return inspect(GPU_A);
      }
      if (args[0] === "run") created = true;
      return "ok";
    });
    const runStreaming = vi.fn(async (_c: string, _a: string[], onOutput: (t: string) => void) => {
      onOutput("aaaaaa111111: Pulling fs layer\nbbbbbb222222: Pulling fs layer\naaaaaa111111: Pull complete\n");
      await new Promise<void>((resolve) => { release = resolve; });
    });
    const fetchFn = vi.fn(async () => new Response("{}", { status: 200 }));
    const manager = new ManagedGpuLaneManager({ run, runStreaming, fetchFn, platform: "win32" });
    const started = manager.start(GPU_A);
    await vi.waitFor(() => expect(runStreaming).toHaveBeenCalled());
    expect(runStreaming.mock.calls[0]!.slice(0, 2)).toEqual(["docker", ["pull", "ollama/ollama:latest"]]);
    const during = (await manager.list()).find((lane) => lane.gpuUuid === GPU_A)!;
    expect(during.progress).toMatchObject({ phase: "pulling", layersDone: 1, layersTotal: 2, text: "Downloading Ollama image… layer 1 / 2" });
    release();
    await expect(started).resolves.toMatchObject({ state: "running" });
    expect(calls.some((a) => a[0] === "run")).toBe(true);
    const after = (await manager.list()).find((lane) => lane.gpuUuid === GPU_A)!;
    expect(after.progress).toBeUndefined();
  });

  it("skips the pull when the image is already present", async () => {
    const name = managedGpuLaneIdentity(GPU_A).containerName;
    let created = false;
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (_command === "nvidia-smi") return inventory;
      if (args[0] === "container" && args[1] === "inspect" && args[2] === name) {
        if (!created) throw new Error(`No such object: ${name}`);
        return inspect(GPU_A);
      }
      if (args[0] === "run") created = true;
      return "ok";
    });
    const runStreaming = vi.fn(async () => undefined);
    const manager = new ManagedGpuLaneManager({ run, runStreaming, fetchFn: vi.fn(async () => new Response("{}")), platform: "win32" });
    await manager.start(GPU_A);
    expect(runStreaming).not.toHaveBeenCalled();
  });

  describe("startup recovery", () => {
    function setup(opts: { containerExists: boolean; volumeExists: boolean }) {
      const id = managedGpuLaneIdentity(GPU_A);
      let created = false;
      const calls: string[][] = [];
      const run = vi.fn(async (command: string, args: string[]) => {
        calls.push(args);
        if (command === "nvidia-smi") return inventory;
        if (args[0] === "container" && args[1] === "inspect") {
          if (opts.containerExists || created) return inspect(GPU_A);
          throw new Error(`Error response from daemon: No such container: ${id.containerName}`);
        }
        if (args[0] === "volume" && args[1] === "inspect") {
          if (opts.volumeExists) return "[]";
          throw new Error(`No such volume: ${id.volumeName}`);
        }
        if (args[0] === "run") created = true;
        return "ok";
      });
      const warn = vi.fn();
      const manager = new ManagedGpuLaneManager({ run, warn, fetchFn: vi.fn(async () => new Response("{}")), platform: "win32" });
      return { manager, calls, warn };
    }

    it("recreates a missing container from its surviving volume and logs a warning", async () => {
      const { manager, calls, warn } = setup({ containerExists: false, volumeExists: true });
      const recovered = await manager.recoverMissing([GPU_A]);
      expect(recovered).toHaveLength(1);
      const runArgs = calls.find((a) => a[0] === "run")!;
      expect(runArgs).toEqual(buildManagedGpuLaneArgs({ uuid: GPU_A, ...managedGpuLaneIdentity(GPU_A) }));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("lane container was missing; recreated from volume"));
    });

    it("does nothing when there is no surviving volume (lane never started)", async () => {
      const { manager, calls, warn } = setup({ containerExists: false, volumeExists: false });
      expect(await manager.recoverMissing([GPU_A])).toEqual([]);
      expect(calls.some((a) => a[0] === "run")).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    });

    it("leaves an existing container alone", async () => {
      const { manager, calls } = setup({ containerExists: true, volumeExists: true });
      expect(await manager.recoverMissing([GPU_A])).toEqual([]);
      expect(calls.some((a) => a[0] === "run" || (a[0] === "container" && a[1] === "start"))).toBe(false);
    });

    it("does not guess when Docker itself is unreachable", async () => {
      const run = vi.fn(async (command: string) => {
        if (command === "nvidia-smi") return inventory;
        throw new Error("Cannot connect to the Docker daemon");
      });
      const manager = new ManagedGpuLaneManager({ run, warn: vi.fn(), platform: "win32" });
      expect(await manager.recoverMissing([GPU_A])).toEqual([]);
      expect(run).not.toHaveBeenCalledWith("docker", expect.arrayContaining(["run"]), expect.anything());
    });
  });
});
