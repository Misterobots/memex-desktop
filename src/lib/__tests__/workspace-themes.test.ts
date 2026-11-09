// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE,
  WORKSPACE_THEME_PRESETS,
  applyAppearanceToDocument,
  getThemePreset,
  resolveEffectivePalette,
} from "../workspace-themes";

describe("workspace-themes & UI scale application", () => {
  it("provides built-in Memex, ChatGPT, Claude Code, and Codex themes with dark and light palettes", () => {
    const ids = WORKSPACE_THEME_PRESETS.map((t) => t.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "memex",
        "chatgpt",
        "claude",
        "absolutely",
        "ayu",
        "catppuccin",
        "dracula",
        "everforest",
        "github",
        "gruvbox",
        "linear",
        "lobster",
      ]),
    );

    for (const preset of WORKSPACE_THEME_PRESETS) {
      expect(preset.dark.canvas).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.dark.accent).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.light.canvas).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.light.accent).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("scales root font-size and --memex-code-font-size proportionally with uiScale", () => {
    const root = document.createElement("html");

    applyAppearanceToDocument(DEFAULT_APPEARANCE, 1, root);
    expect(root.style.fontSize).toBe("14px");
    expect(root.style.getPropertyValue("--memex-ui-font-size")).toBe("14px");
    expect(root.style.getPropertyValue("--memex-code-font-size")).toBe("12.5px");

    applyAppearanceToDocument(DEFAULT_APPEARANCE, 1.25, root);
    expect(root.style.fontSize).toBe("17.5px");
    expect(root.style.getPropertyValue("--memex-ui-font-size")).toBe("17.5px");
    expect(root.style.getPropertyValue("--memex-code-font-size")).toBe("15.63px");

    applyAppearanceToDocument({ ...DEFAULT_APPEARANCE, uiFontSize: 16, codeFontSize: 14 }, 1.1, root);
    expect(root.style.fontSize).toBe("17.6px");
    expect(root.style.getPropertyValue("--memex-code-font-size")).toBe("15.4px");
  });

  it("applies preset and custom color overrides to CSS variables", () => {
    const root = document.createElement("html");
    const dracula = getThemePreset("dracula");

    applyAppearanceToDocument({ ...DEFAULT_APPEARANCE, themeId: "dracula", mode: "dark" }, 1, root);
    expect(root.dataset.theme).toBe("dracula");
    expect(root.dataset.colorMode).toBe("dark");
    expect(root.style.getPropertyValue("--memex-hex-accent")).toBe(dracula.dark.accent.toLowerCase());
    expect(root.style.getPropertyValue("--memex-color-accent")).toBe("255 121 198");

    const custom = resolveEffectivePalette({
      ...DEFAULT_APPEARANCE,
      themeId: "dracula",
      mode: "dark",
      customAccent: "#123456",
      customBackground: "#101014",
      customForeground: "#fafafa",
    });
    expect(custom.palette.accent).toBe("#123456");
    expect(custom.palette.canvas).toBe("#101014");
    expect(custom.palette.text).toBe("#fafafa");
  });
});
