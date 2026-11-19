// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "../views/SettingsView";
import { clearEditorBuffers, setEditorBuffer } from "../../lib/editorBufferStore";

const { getAll, del, setPolicy, addRoot, autoSet, getPolicy } = vi.hoisted(() => ({ getAll: vi.fn(), del: vi.fn(), setPolicy: vi.fn(), addRoot: vi.fn(), autoSet: vi.fn(), getPolicy: vi.fn() }));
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
      getPolicy,
      setPolicy,
      addRoot,
    },
    autoStart: { get: vi.fn().mockResolvedValue(false), set: autoSet },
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

const search = async (query: string) => {
  render(<SettingsView />);
  const box = await screen.findByRole("searchbox", { name: "Search settings" });
  fireEvent.change(box, { target: { value: query } });
};

beforeEach(() => {
  getAll.mockResolvedValue([LOCAL]);
  getPolicy.mockResolvedValue({ mode: "workspace", roots: ["/repo"] });
  setPolicy.mockResolvedValue(undefined);
  addRoot.mockResolvedValue(undefined);
  autoSet.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); localStorage.clear(); clearEditorBuffers(); });

describe("safety-relevant settings writes", () => {
  it("rolls the permission mode back and shows an inline error when the write fails", async () => {
    setPolicy.mockRejectedValue(new Error("policy store locked"));
    await search("permission mode");
    const trusted = await screen.findByRole("button", { name: "trusted" });
    const workspace = screen.getByRole("button", { name: "workspace" });
    await waitFor(() => expect(workspace.className).toContain("border-accent/50"));
    fireEvent.click(trusted);
    const alert = await screen.findByTestId("settings-error");
    expect(alert.textContent).toContain("policy store locked");
    expect(alert.textContent).toContain("workspace");
    expect(screen.getByRole("button", { name: "workspace" }).className).toContain("border-accent/50");
    expect(screen.getByRole("button", { name: "trusted" }).className).not.toContain("border-accent/50");
  });

  it("keeps the new permission mode and shows no error when the write succeeds", async () => {
    await search("permission mode");
    fireEvent.click(await screen.findByRole("button", { name: "ask" }));
    await waitFor(() => expect(setPolicy).toHaveBeenCalledWith({ mode: "ask" }));
    expect(screen.queryByTestId("settings-error")).toBeNull();
    expect(screen.getByRole("button", { name: "ask" }).className).toContain("border-accent/50");
  });

  it("surfaces a load failure instead of silently showing defaults", async () => {
    getPolicy.mockRejectedValue(new Error("bridge down"));
    await search("permission mode");
    const alert = await screen.findByTestId("settings-error");
    expect(alert.textContent).toContain("bridge down");
    expect(alert.textContent).toContain("defaults");
  });

  it("shows an inline error when adding a workspace root fails", async () => {
    addRoot.mockRejectedValue(new Error("not a directory"));
    await search("permission mode");
    const input = await screen.findByPlaceholderText(/path/i);
    fireEvent.change(input, { target: { value: "/nope" } });
    fireEvent.click(screen.getByRole("button", { name: /^add$/i }));
    expect((await screen.findByTestId("settings-error")).textContent).toContain("not a directory");
    expect((input as HTMLInputElement).value).toBe("/nope");
  });
});

describe("reload paths honour unsaved editor edits", () => {
  const open = async () => {
    await search("Local LLMs");
    return screen.findByRole("button", { name: /Set up Local LLMs/i });
  };

  it("asks before 'Set up Local LLMs' when an editor buffer is dirty, and does nothing on cancel", async () => {
    setEditorBuffer("/repo/a.ts", { content: "edited", original: "orig" });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const button = await open();
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("a.ts"));
    const requireWizard = (await import("../../lib/desktop")).desktop()!.config.requireWizard as any;
    await Promise.resolve();
    expect(requireWizard).not.toHaveBeenCalled();
  });

  it("does not prompt when nothing is unsaved", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const button = await open();
    fireEvent.click(button);
    const requireWizard = (await import("../../lib/desktop")).desktop()!.config.requireWizard as any;
    await waitFor(() => expect(requireWizard).toHaveBeenCalled());
    expect(confirm).not.toHaveBeenCalled();
  });
});
