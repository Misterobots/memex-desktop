// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "../views/SettingsView";

const { getAll, del } = vi.hoisted(() => ({ getAll: vi.fn(), del: vi.fn() }));
let bridgeSingleton: any;
vi.mock("../../lib/desktop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/desktop")>();
  return {
    ...actual,
    isDesktop: () => true,
    desktop: () => (bridgeSingleton ??= {
    config: {
      getAll: getAll,
      getActive: vi.fn().mockResolvedValue({ id: "local", name: "Localhost", agentRuntime: "http://127.0.0.1:8008", mempalace: "http://127.0.0.1:8200", readonly: true }),
      setActive: vi.fn(),
      save: vi.fn(),
      delete: del,
      requireWizard: vi.fn(),
    },
    workspace: {
      getPolicy: vi.fn().mockResolvedValue({ mode: "workspace", roots: ["/repo"] }),
      setPolicy: vi.fn(),
      addRoot: vi.fn(),
    },
    autoStart: { get: vi.fn().mockResolvedValue(false), set: vi.fn() },
    browser: { getExtensionIds: vi.fn().mockResolvedValue([]), setExtensionIds: vi.fn() },
    shortcuts: {
      get: vi.fn().mockResolvedValue({ toggleQuick: "Ctrl+Space", showWindow: "Ctrl+Shift+M", newChat: "Ctrl+N" }),
      set: vi.fn(),
    },
    updater: {
      getStatus: vi.fn().mockResolvedValue({ state: "current" }),
      onStatus: vi.fn().mockReturnValue(() => {}),
      check: vi.fn(),
      install: vi.fn(),
    },
    version: vi.fn().mockResolvedValue("0.1.188"),
    cadPrint: {
      getBridgeConfig: vi.fn().mockResolvedValue({ configured: false, envPath: "", url: "", importedAt: null }),
      importBridgeConfig: vi.fn(),
    },
    harness: {
      status: vi.fn().mockResolvedValue({ state: "ready", baseUrl: "http://127.0.0.1:8008" }),
      onStatus: vi.fn().mockReturnValue(() => {}),
      setManaged: vi.fn(),
    },
    identity: {
      get: vi.fn().mockResolvedValue("desktop"),
      set: vi.fn(),
    },
    gpuLanes: { list: vi.fn().mockResolvedValue([]) },
    routing: { get: vi.fn().mockResolvedValue({ routing: { routing: {} } }) },
    engines: { list: vi.fn().mockResolvedValue([]), models: vi.fn().mockResolvedValue([]) },
  }),
  };
});

vi.mock("./SkillRegistry", () => ({ SkillRegistry: () => <div>SkillRegistry stub</div> }));
vi.mock("./McpBridge", () => ({ McpBridge: () => <div>McpBridge stub</div> }));
vi.mock("./DecompConnect", () => ({ DecompConnect: () => <div>DecompConnect stub</div> }));
vi.mock("./GitHubPushConnect", () => ({ GitHubPushConnect: () => <div>GitHubPushConnect stub</div> }));
vi.mock("./Hooks", () => ({ Hooks: () => <div>Hooks stub</div> }));
vi.mock("../setup/UnrealEngineSetup", () => ({ UnrealEngineSetup: () => <div>UnrealEngineSetup stub</div> }));
vi.mock("./RuntimeNodes", () => ({ RuntimeNodes: () => <div>RuntimeNodes stub</div> }));
vi.mock("./ModelProviders", () => ({ ModelProviders: () => <div>ModelProviders stub</div> }));
vi.mock("./AddModel", () => ({ AddModel: () => <div>AddModel stub</div> }));
vi.mock("./GpuLanesSection", () => ({ GpuLanesSection: () => <div>GpuLanesSection stub</div> }));
vi.mock("./EmbedderChoice", () => ({ EmbedderChoice: () => <div>EmbedderChoice stub</div> }));


const LOCAL = { id: "local", name: "Localhost", agentRuntime: "http://127.0.0.1:8008", mempalace: "http://127.0.0.1:8200", readonly: true };
const CLOUD = { id: "cloud", name: "Cloud gateway", agentRuntime: "https://gw.example.com", mempalace: "https://gw.example.com/mp" };

beforeEach(() => { getAll.mockResolvedValue([LOCAL, CLOUD]); del.mockResolvedValue(undefined); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("Routing profile Remove", () => {
  it("is confirmed, naming the profile and that its key goes with it", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("tab", { name: /Models & Providers/i }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search settings" }), { target: { value: "profiles" } });
    const remove = await screen.findByRole("button", { name: "Remove" });

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(remove);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Cloud gateway"));
    expect(confirm.mock.calls[0][0]).toContain("API key");
    expect(del).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(remove);
    await waitFor(() => expect(del).toHaveBeenCalledWith("cloud"));
  });
});
