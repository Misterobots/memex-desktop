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
    HostConfig: { DeviceRequests: [{ Driver: "nvidia", Count: 0, DeviceIDs: [uuid], Capabilities: [["gpu"]] }] },
    NetworkSettings: { Ports: { "11434/tcp": [{ HostIp: "127.0.0.1", HostPort: hostPort }] } },
  }]);
}

describe("managed Ollama GPU lanes", () => {
  it("keeps lane identities stable and distinct by GPU UUID", () => {
    expect(managedGpuLaneIdentity(GPU_A)).toEqual(managedGpuLaneIdentity(GPU_A));
    expect(managedGpuLaneIdentity(GPU_A).engineId).not.toBe(managedGpuLaneIdentity(GPU_B).engineId);
    expect(gpuUuidFromInventoryId(`nvidia:${GPU_A}`)).toBe(GPU_A);
    expect(gpuUuidFromInventoryId("wmi:0")).toBeNull();
  });

  it("creates each container with one UUID device request and a dedicated model volume", () => {
    const identity = managedGpuLaneIdentity(GPU_A);
    const args = buildManagedGpuLaneArgs({ uuid: GPU_A, ...identity });
    expect(args).toContain(`device=${GPU_A}`);
    expect(args).toContain(`CUDA_VISIBLE_DEVICES=${GPU_A}`);
    expect(args).toContain(`NVIDIA_VISIBLE_DEVICES=${GPU_A}`);
    expect(args).toContain(`${identity.volumeName}:/root/.ollama`);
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

    expect(lanes).toHaveLength(2);
    expect(lanes.map((lane) => lane.state)).toEqual(["available", "available"]);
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
});
