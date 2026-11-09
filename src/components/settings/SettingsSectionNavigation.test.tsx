// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsSectionNavigation, settingsSectionId, SETTINGS_SECTIONS } from "./SettingsSectionNavigation";
import { SETTINGS_CATEGORIES, categoryForSectionTitle, SettingsView } from "../views/SettingsView";
import { useStore } from "../../lib/store";

vi.mock("../../lib/desktop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/desktop")>();
  return {
    ...actual,
    isDesktop: () => true,
    desktop: () => ({
    config: {
      getAll: vi.fn().mockResolvedValue([{ id: "local", name: "Localhost", agentRuntime: "http://127.0.0.1:8008", mempalace: "http://127.0.0.1:8200", readonly: true }]),
      getActive: vi.fn().mockResolvedValue({ id: "local", name: "Localhost", agentRuntime: "http://127.0.0.1:8008", mempalace: "http://127.0.0.1:8200", readonly: true }),
      setActive: vi.fn(),
      save: vi.fn(),
      delete: vi.fn(),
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

afterEach(cleanup);

describe("SettingsSectionNavigation & Categorized SettingsView", () => {
  it("offers direct anchors to named settings sections including Decomp", () => {
    render(<SettingsSectionNavigation />);
    fireEvent.click(screen.getByText("Jump to a setting"));
    expect(screen.getByRole("navigation", { name: "Settings sections" }).querySelector('a[href="#settings-decomp-wtf-agents"]')).toBeTruthy();
    expect(settingsSectionId("GitHub — Pull Requests")).toBe("settings-github-pull-requests");
  });

  it("maps every named settings section to a category", () => {
    for (const title of SETTINGS_SECTIONS) {
      const catId = categoryForSectionTitle(title);
      expect(SETTINGS_CATEGORIES.some((c) => c.id === catId)).toBe(true);
    }
  });

  it("organizes Settings into category tabs and filters across all categories when searching", () => {
    const { container } = render(<SettingsView />);

    // Defaults to "General & Appearance" category instead of rendering all 23 sections at once
    expect(container.querySelector("#settings-appearance-layout")).not.toBeNull();
    expect(container.querySelector("#settings-memex-code")).not.toBeNull();
    expect(container.querySelector("#settings-model-providers")).toBeNull();
    expect(container.querySelector("#settings-permission-mode")).toBeNull();

    // Switching to "Models & Providers" shows model sections and hides general sections
    fireEvent.click(screen.getByRole("tab", { name: /Models & Providers/i }));
    expect(container.querySelector("#settings-model-providers")).not.toBeNull();
    expect(container.querySelector("#settings-local-llms")).not.toBeNull();
    expect(container.querySelector("#settings-appearance-layout")).toBeNull();

    // Searching filters across all categories immediately
    const searchInput = screen.getByRole("searchbox", { name: "Search settings" });
    fireEvent.change(searchInput, { target: { value: "decomp" } });
    expect(container.querySelector("#settings-decomp-wtf-agents")).not.toBeNull();
    expect(container.querySelector("#settings-model-providers")).toBeNull();

    // Clearing the filter returns to the selected category
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(container.querySelector("#settings-model-providers")).not.toBeNull();
    expect(container.querySelector("#settings-decomp-wtf-agents")).toBeNull();
  });

  it("allows selecting built-in Codex/Claude themes and customizing colors and font sizes in Appearance & layout", () => {
    render(<SettingsView />);

    // Open the theme dropdown and select Catppuccin
    fireEvent.click(screen.getByRole("button", { name: "Select theme preset" }));
    const listbox = screen.getByRole("listbox", { name: "Built-in themes" });
    expect(listbox.textContent).toContain("Catppuccin");
    expect(listbox.textContent).toContain("Dracula");
    expect(listbox.textContent).toContain("Claude Code");
    expect(listbox.textContent).toContain("Gruvbox");

    fireEvent.click(screen.getByRole("option", { name: /Catppuccin/i }));
    expect(useStore.getState().appearance.themeId).toBe("catppuccin");

    // Customize Accent hex and UI/Code font size
    const accentHex = screen.getByRole("textbox", { name: "Accent hex" });
    fireEvent.change(accentHex, { target: { value: "#ff5500" } });
    fireEvent.blur(accentHex);
    expect(useStore.getState().appearance.customAccent).toBe("#ff5500");

    const uiFontInput = screen.getByRole("spinbutton", { name: "UI font size" });
    fireEvent.change(uiFontInput, { target: { value: "16" } });
    expect(useStore.getState().appearance.uiFontSize).toBe(16);
  });
});
