export type ThemeColorMode = "system" | "light" | "dark";
export type UiFontFamilyId = "system" | "sans" | "serif" | "mono";
export type CodeFontFamilyId = "system" | "cascadia" | "jetbrains" | "fira" | "consolas";

export interface ThemePalette {
  canvas: string;
  surface: string;
  surface2: string;
  surface3: string;
  border: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  accentdim: string;
  accent2: string;
  green: string;
  yellow: string;
  red: string;
  userbubble: string;
  terminal: string;
}

export interface WorkspaceThemePreset {
  id: string;
  label: string;
  group: "default" | "codex";
  description: string;
  badgeColor: string;
  badgeBg: string;
  dark: ThemePalette;
  light: ThemePalette;
}

export interface AppearancePreferences {
  mode: ThemeColorMode;
  themeId: string;
  customAccent?: string;
  customBackground?: string;
  customSurface?: string;
  customForeground?: string;
  uiFontFamily: UiFontFamilyId;
  codeFontFamily: CodeFontFamilyId;
  uiFontSize: number;
  codeFontSize: number;
  contrast: number;
}

export const DEFAULT_APPEARANCE: AppearancePreferences = {
  mode: "dark",
  themeId: "memex",
  uiFontFamily: "system",
  codeFontFamily: "system",
  uiFontSize: 14,
  codeFontSize: 12.5,
  contrast: 60,
};

export const UI_FONT_FAMILIES: Array<{ id: UiFontFamilyId; label: string; stack: string }> = [
  {
    id: "system",
    label: "System",
    stack: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  },
  {
    id: "sans",
    label: "Inter / Modern Sans",
    stack: "'Inter', 'Segoe UI Variable Display', 'Segoe UI', system-ui, sans-serif",
  },
  {
    id: "serif",
    label: "Editorial Serif",
    stack: "'Charter', 'Iowan Old Style', 'Georgia', Cambria, serif",
  },
  {
    id: "mono",
    label: "Monospace UI",
    stack: "'Cascadia Code', 'JetBrains Mono', 'Fira Code', 'SF Mono', Consolas, monospace",
  },
];

export const CODE_FONT_FAMILIES: Array<{ id: CodeFontFamilyId; label: string; stack: string }> = [
  {
    id: "system",
    label: "System",
    stack: "'Cascadia Code', 'Fira Code', 'SF Mono', Consolas, monospace",
  },
  {
    id: "cascadia",
    label: "Cascadia Code",
    stack: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace",
  },
  {
    id: "jetbrains",
    label: "JetBrains Mono",
    stack: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  },
  {
    id: "fira",
    label: "Fira Code",
    stack: "'Fira Code', 'Cascadia Code', Consolas, monospace",
  },
  {
    id: "consolas",
    label: "Consolas / SF Mono",
    stack: "'SF Mono', Consolas, 'Liberation Mono', Menlo, monospace",
  },
];

export const WORKSPACE_THEME_PRESETS: WorkspaceThemePreset[] = [
  {
    id: "memex",
    label: "Memex Ink",
    group: "default",
    description: "Layered ink-and-slate surfaces with teal accent",
    badgeColor: "#62d4c1",
    badgeBg: "#141c28",
    dark: {
      canvas: "#0d121b",
      surface: "#141c28",
      surface2: "#1d2837",
      surface3: "#263447",
      border: "#2b394b",
      text: "#e7edf5",
      muted: "#a0aec0",
      faint: "#74859a",
      accent: "#62d4c1",
      accentdim: "#3fbba8",
      accent2: "#a99af8",
      green: "#78c99e",
      yellow: "#edbd71",
      red: "#e9828d",
      userbubble: "#1a2635",
      terminal: "#090d14",
    },
    light: {
      canvas: "#f6f8fb",
      surface: "#ffffff",
      surface2: "#eef2f7",
      surface3: "#e2e8f0",
      border: "#cbd5e1",
      text: "#0f172a",
      muted: "#475569",
      faint: "#64748b",
      accent: "#0d9488",
      accentdim: "#0f766e",
      accent2: "#6366f1",
      green: "#16a34a",
      yellow: "#d97706",
      red: "#dc2626",
      userbubble: "#e6eff8",
      terminal: "#f1f5f9",
    },
  },
  {
    id: "chatgpt",
    label: "ChatGPT",
    group: "default",
    description: "Neutral graphite dark and crisp daylight surfaces",
    badgeColor: "#3b82f6",
    badgeBg: "#171717",
    dark: {
      canvas: "#171717",
      surface: "#212121",
      surface2: "#2f2f2f",
      surface3: "#3a3a3a",
      border: "#383838",
      text: "#ffffff",
      muted: "#b4b4b4",
      faint: "#8e8e8e",
      accent: "#3b82f6",
      accentdim: "#2563eb",
      accent2: "#a855f7",
      green: "#4ade80",
      yellow: "#facc15",
      red: "#f87171",
      userbubble: "#2f2f2f",
      terminal: "#0f0f0f",
    },
    light: {
      canvas: "#ffffff",
      surface: "#f9f9f9",
      surface2: "#efefef",
      surface3: "#e3e3e3",
      border: "#dcdcdc",
      text: "#0d0d0d",
      muted: "#5d5d5d",
      faint: "#8f8f8f",
      accent: "#2563eb",
      accentdim: "#1d4ed8",
      accent2: "#7c3aed",
      green: "#16a34a",
      yellow: "#ca8a04",
      red: "#dc2626",
      userbubble: "#f4f4f4",
      terminal: "#f3f4f6",
    },
  },
  {
    id: "claude",
    label: "Claude Code",
    group: "codex",
    description: "Warm charcoal studio with terracotta clay accent",
    badgeColor: "#d97757",
    badgeBg: "#191816",
    dark: {
      canvas: "#141413",
      surface: "#1c1b19",
      surface2: "#262522",
      surface3: "#312f2b",
      border: "#363430",
      text: "#f0eee6",
      muted: "#b0aea5",
      faint: "#828078",
      accent: "#d97757",
      accentdim: "#c26142",
      accent2: "#b494f0",
      green: "#7bc28d",
      yellow: "#e5b567",
      red: "#e06c75",
      userbubble: "#282623",
      terminal: "#0f0f0e",
    },
    light: {
      canvas: "#faf9f5",
      surface: "#f2f0e8",
      surface2: "#e8e5db",
      surface3: "#dcd8cc",
      border: "#d4d0c4",
      text: "#191918",
      muted: "#5c5a54",
      faint: "#87847c",
      accent: "#c6613f",
      accentdim: "#a84e30",
      accent2: "#7c5cdb",
      green: "#267a44",
      yellow: "#b87a14",
      red: "#c93b3b",
      userbubble: "#ebe7dc",
      terminal: "#f2efe6",
    },
  },
  {
    id: "absolutely",
    label: "Absolutely",
    group: "codex",
    description: "Pure obsidian contrast with warm coral ember",
    badgeColor: "#e07a5f",
    badgeBg: "#121110",
    dark: {
      canvas: "#0c0c0c",
      surface: "#141414",
      surface2: "#1f1f1f",
      surface3: "#2a2a2a",
      border: "#2e2e2e",
      text: "#f5f2eb",
      muted: "#a8a29e",
      faint: "#78716c",
      accent: "#e07a5f",
      accentdim: "#c86449",
      accent2: "#a78bfa",
      green: "#81b29a",
      yellow: "#f2cc8f",
      red: "#f07167",
      userbubble: "#211e1c",
      terminal: "#070707",
    },
    light: {
      canvas: "#fcfbf9",
      surface: "#f4f1ea",
      surface2: "#eae5db",
      surface3: "#ded8cc",
      border: "#d6cfc2",
      text: "#1c1917",
      muted: "#57534e",
      faint: "#78716c",
      accent: "#c85a3c",
      accentdim: "#a9472c",
      accent2: "#6d28d9",
      green: "#2a7f62",
      yellow: "#b47b18",
      red: "#c93b3b",
      userbubble: "#ece6dc",
      terminal: "#f4f1ea",
    },
  },
  {
    id: "ayu",
    label: "Ayu",
    group: "codex",
    description: "Ayu Mirage deep navy with warm golden amber",
    badgeColor: "#ffcc66",
    badgeBg: "#1f2430",
    dark: {
      canvas: "#171b24",
      surface: "#1f2430",
      surface2: "#272d3b",
      surface3: "#32394a",
      border: "#333b4d",
      text: "#cccac2",
      muted: "#8a9199",
      faint: "#606975",
      accent: "#ffcc66",
      accentdim: "#f2ae49",
      accent2: "#dfbfff",
      green: "#bae67e",
      yellow: "#ffd580",
      red: "#f28779",
      userbubble: "#262d3d",
      terminal: "#11141c",
    },
    light: {
      canvas: "#fafafa",
      surface: "#f3f4f5",
      surface2: "#e7eaed",
      surface3: "#dbdfe4",
      border: "#d4d8de",
      text: "#5c6166",
      muted: "#787b80",
      faint: "#9da2a6",
      accent: "#ff9940",
      accentdim: "#e67e22",
      accent2: "#a37acc",
      green: "#6cbf43",
      yellow: "#f2ae49",
      red: "#f07171",
      userbubble: "#eef0f2",
      terminal: "#f3f4f5",
    },
  },
  {
    id: "catppuccin",
    label: "Catppuccin",
    group: "codex",
    description: "Soothing Catppuccin Mocha pastel mauve & lavender",
    badgeColor: "#cba6f7",
    badgeBg: "#1e1e2e",
    dark: {
      canvas: "#181825",
      surface: "#1e1e2e",
      surface2: "#313244",
      surface3: "#45475a",
      border: "#45475a",
      text: "#cdd6f4",
      muted: "#a6adc8",
      faint: "#6c7086",
      accent: "#cba6f7",
      accentdim: "#b4befe",
      accent2: "#89b4fa",
      green: "#a6e3a1",
      yellow: "#f9e2af",
      red: "#f38ba8",
      userbubble: "#2a2b3d",
      terminal: "#11111b",
    },
    light: {
      canvas: "#eff1f5",
      surface: "#e6e9ef",
      surface2: "#dce0e8",
      surface3: "#ccd0da",
      border: "#bcc0cc",
      text: "#4c4f69",
      muted: "#6c6f85",
      faint: "#8c8fa1",
      accent: "#8839ef",
      accentdim: "#7287fd",
      accent2: "#1e66f5",
      green: "#40a02b",
      yellow: "#df8e1d",
      red: "#d20f39",
      userbubble: "#dce0e8",
      terminal: "#e6e9ef",
    },
  },
  {
    id: "dracula",
    label: "Dracula",
    group: "codex",
    description: "Classic Dracula slate with vibrant pink & purple",
    badgeColor: "#ff79c6",
    badgeBg: "#282a36",
    dark: {
      canvas: "#1e1f29",
      surface: "#282a36",
      surface2: "#343746",
      surface3: "#414558",
      border: "#44475a",
      text: "#f8f8f2",
      muted: "#b0b8d1",
      faint: "#6272a4",
      accent: "#ff79c6",
      accentdim: "#bd93f9",
      accent2: "#8be9fd",
      green: "#50fa7b",
      yellow: "#f1fa8c",
      red: "#ff5555",
      userbubble: "#343746",
      terminal: "#171820",
    },
    light: {
      canvas: "#f8f8f2",
      surface: "#ffffff",
      surface2: "#efefe8",
      surface3: "#e2e2d8",
      border: "#d4d4c8",
      text: "#282a36",
      muted: "#555970",
      faint: "#7d829c",
      accent: "#d63384",
      accentdim: "#9b51e0",
      accent2: "#0088cc",
      green: "#1f9d55",
      yellow: "#b7791f",
      red: "#e53e3e",
      userbubble: "#efefe8",
      terminal: "#f2f2eb",
    },
  },
  {
    id: "everforest",
    label: "Everforest",
    group: "codex",
    description: "Organic woodland greens and warm parchment",
    badgeColor: "#a7c080",
    badgeBg: "#272e33",
    dark: {
      canvas: "#1e2326",
      surface: "#272e33",
      surface2: "#2e383c",
      surface3: "#374145",
      border: "#414b50",
      text: "#d3c6aa",
      muted: "#9da9a0",
      faint: "#7a8478",
      accent: "#a7c080",
      accentdim: "#83c092",
      accent2: "#d699b6",
      green: "#a7c080",
      yellow: "#dbbc7f",
      red: "#e67e80",
      userbubble: "#2e383c",
      terminal: "#181c1f",
    },
    light: {
      canvas: "#fdf6e3",
      surface: "#f4f0d9",
      surface2: "#efebd4",
      surface3: "#e6e2cc",
      border: "#dcd7be",
      text: "#5c6a72",
      muted: "#708089",
      faint: "#939f91",
      accent: "#8da101",
      accentdim: "#35a77c",
      accent2: "#df69ba",
      green: "#8da101",
      yellow: "#dfa000",
      red: "#f85552",
      userbubble: "#efebd4",
      terminal: "#f4f0d9",
    },
  },
  {
    id: "github",
    label: "GitHub",
    group: "codex",
    description: "GitHub Primer dark dimmed and clean light",
    badgeColor: "#58a6ff",
    badgeBg: "#0d1117",
    dark: {
      canvas: "#0d1117",
      surface: "#161b22",
      surface2: "#21262d",
      surface3: "#30363d",
      border: "#30363d",
      text: "#e6edf3",
      muted: "#8b949e",
      faint: "#6e7681",
      accent: "#58a6ff",
      accentdim: "#388bfd",
      accent2: "#bc8cff",
      green: "#3fb950",
      yellow: "#d29922",
      red: "#f85149",
      userbubble: "#1f2937",
      terminal: "#090c10",
    },
    light: {
      canvas: "#ffffff",
      surface: "#f6f8fa",
      surface2: "#eaeef2",
      surface3: "#d0d7de",
      border: "#d0d7de",
      text: "#1f2328",
      muted: "#59636e",
      faint: "#818b98",
      accent: "#0969da",
      accentdim: "#0550ae",
      accent2: "#8250df",
      green: "#1a7f37",
      yellow: "#9a6700",
      red: "#cf222e",
      userbubble: "#ddf4ff",
      terminal: "#f6f8fa",
    },
  },
  {
    id: "gruvbox",
    label: "Gruvbox",
    group: "codex",
    description: "Retro warm groove with earthy amber and aqua",
    badgeColor: "#fe8019",
    badgeBg: "#282828",
    dark: {
      canvas: "#1d2021",
      surface: "#282828",
      surface2: "#32302f",
      surface3: "#3c3836",
      border: "#504945",
      text: "#ebdbb2",
      muted: "#bdae93",
      faint: "#928374",
      accent: "#fe8019",
      accentdim: "#d65d0e",
      accent2: "#d3869b",
      green: "#b8bb26",
      yellow: "#fabd2f",
      red: "#fb4934",
      userbubble: "#3c3836",
      terminal: "#141617",
    },
    light: {
      canvas: "#fbf1c7",
      surface: "#f2e5bc",
      surface2: "#ebdbb2",
      surface3: "#d5c4a1",
      border: "#d5c4a1",
      text: "#3c3836",
      muted: "#665c54",
      faint: "#928374",
      accent: "#af3a03",
      accentdim: "#b57614",
      accent2: "#8f3f71",
      green: "#79740e",
      yellow: "#b57614",
      red: "#9d0006",
      userbubble: "#ebdbb2",
      terminal: "#f2e5bc",
    },
  },
  {
    id: "linear",
    label: "Linear",
    group: "codex",
    description: "Precision carbon surfaces with electric indigo",
    badgeColor: "#5e6ad2",
    badgeBg: "#121316",
    dark: {
      canvas: "#0b0b0e",
      surface: "#121318",
      surface2: "#1b1d24",
      surface3: "#242731",
      border: "#262936",
      text: "#f2f4f8",
      muted: "#9599a6",
      faint: "#646878",
      accent: "#6e79d6",
      accentdim: "#5e6ad2",
      accent2: "#9e8cfc",
      green: "#4cb782",
      yellow: "#f2c94c",
      red: "#eb5757",
      userbubble: "#1a1c26",
      terminal: "#070709",
    },
    light: {
      canvas: "#f7f8f9",
      surface: "#ffffff",
      surface2: "#eff1f4",
      surface3: "#e4e7ec",
      border: "#dfe2e7",
      text: "#16171b",
      muted: "#5f636e",
      faint: "#8b909d",
      accent: "#5e6ad2",
      accentdim: "#4b56ba",
      accent2: "#7c66dc",
      green: "#278759",
      yellow: "#c4841d",
      red: "#d93838",
      userbubble: "#eceefe",
      terminal: "#f3f4f6",
    },
  },
  {
    id: "lobster",
    label: "Lobster",
    group: "codex",
    description: "Deep abyssal slate with vibrant crimson lobster",
    badgeColor: "#ff5a5f",
    badgeBg: "#161215",
    dark: {
      canvas: "#110e12",
      surface: "#1a151b",
      surface2: "#261f28",
      surface3: "#332936",
      border: "#3b2e3f",
      text: "#f7edf2",
      muted: "#bba6b2",
      faint: "#87717f",
      accent: "#ff5a5f",
      accentdim: "#e04348",
      accent2: "#ff9e64",
      green: "#68d391",
      yellow: "#f6e05e",
      red: "#fc8181",
      userbubble: "#2a1e24",
      terminal: "#0b090c",
    },
    light: {
      canvas: "#fff9fa",
      surface: "#ffffff",
      surface2: "#f7ebee",
      surface3: "#eddbe0",
      border: "#e3cad1",
      text: "#24161b",
      muted: "#6b5059",
      faint: "#997a84",
      accent: "#e03137",
      accentdim: "#bd2228",
      accent2: "#dd6b20",
      green: "#2f855a",
      yellow: "#b7791f",
      red: "#c53030",
      userbubble: "#fce8ea",
      terminal: "#f7ebee",
    },
  },
];

export function getThemePreset(themeId: string): WorkspaceThemePreset {
  return WORKSPACE_THEME_PRESETS.find((t) => t.id === themeId) ?? WORKSPACE_THEME_PRESETS[0];
}

export function normalizeHex(hex: string | undefined): string | undefined {
  if (!hex) return undefined;
  const cleaned = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) return cleaned.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = cleaned[1];
    const g = cleaned[2];
    const b = cleaned[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return undefined;
}

export function hexToRgbTuple(hex: string): [number, number, number] {
  const norm = normalizeHex(hex) ?? "#000000";
  const n = parseInt(norm.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function hexToRgbChannels(hex: string): string {
  const [r, g, b] = hexToRgbTuple(hex);
  return `${r} ${g} ${b}`;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

export function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [r1, g1, b1] = hexToRgbTuple(hexA);
  const [r2, g2, b2] = hexToRgbTuple(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(r1 * (1 - w) + r2 * w, g1 * (1 - w) + g2 * w, b1 * (1 - w) + b2 * w);
}

export function resolveColorMode(mode: ThemeColorMode): "dark" | "light" {
  if (mode === "light" || mode === "dark") return mode;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

export function resolveEffectivePalette(prefs: AppearancePreferences): {
  resolvedMode: "dark" | "light";
  palette: ThemePalette;
} {
  const preset = getThemePreset(prefs.themeId);
  const resolvedMode = resolveColorMode(prefs.mode);
  const base = { ...(resolvedMode === "light" ? preset.light : preset.dark) };

  const customBg = normalizeHex(prefs.customBackground);
  const customSurface = normalizeHex(prefs.customSurface);
  const customFg = normalizeHex(prefs.customForeground);
  const customAccent = normalizeHex(prefs.customAccent);

  const contrastDelta = ((prefs.contrast ?? 60) - 60) / 100; // -0.3 to +0.4

  const fgAnchor = customFg ?? base.text;
  const bgAnchor = customBg ?? base.canvas;

  if (customBg) {
    base.canvas = customBg;
    if (!customSurface) {
      base.surface = mixHex(customBg, fgAnchor, resolvedMode === "dark" ? 0.05 : 0.03);
    }
    base.surface2 = mixHex(customBg, fgAnchor, resolvedMode === "dark" ? 0.1 : 0.07);
    base.surface3 = mixHex(customBg, fgAnchor, resolvedMode === "dark" ? 0.15 : 0.12);
    base.border = mixHex(customBg, fgAnchor, resolvedMode === "dark" ? 0.18 : 0.18);
    base.terminal = mixHex(customBg, "#000000", resolvedMode === "dark" ? 0.35 : 0.04);
    base.userbubble = mixHex(customBg, customAccent ?? base.accent, resolvedMode === "dark" ? 0.14 : 0.1);
  }

  if (customSurface) {
    base.surface = customSurface;
    base.surface2 = mixHex(customSurface, fgAnchor, 0.06);
    base.surface3 = mixHex(customSurface, fgAnchor, 0.12);
  }

  if (customFg) {
    base.text = customFg;
    base.muted = mixHex(customFg, bgAnchor, 0.32);
    base.faint = mixHex(customFg, bgAnchor, 0.52);
  }

  if (customAccent) {
    base.accent = customAccent;
    base.accentdim = mixHex(customAccent, resolvedMode === "dark" ? "#000000" : "#ffffff", 0.16);
    if (!customBg) {
      base.userbubble = mixHex(base.canvas, customAccent, resolvedMode === "dark" ? 0.14 : 0.1);
    }
  }

  if (Math.abs(contrastDelta) > 0.01) {
    const borderShift = Math.max(0, Math.min(0.45, 0.18 + contrastDelta * 0.25));
    base.border = mixHex(base.canvas, base.text, borderShift);
  }

  return { resolvedMode, palette: base };
}

export function applyAppearanceToDocument(
  prefs: AppearancePreferences,
  uiScale: number,
  root: HTMLElement = document.documentElement,
): void {
  const { resolvedMode, palette } = resolveEffectivePalette(prefs);
  const clampedScale = Math.min(1.25, Math.max(0.9, uiScale || 1));
  const uiPx = Math.min(20, Math.max(11, prefs.uiFontSize || 14));
  const codePx = Math.min(18, Math.max(10, prefs.codeFontSize || 12.5));
  const scaledUiPx = Number((uiPx * clampedScale).toFixed(2));
  const scaledCodePx = Number((codePx * clampedScale).toFixed(2));

  const uiFont = UI_FONT_FAMILIES.find((f) => f.id === prefs.uiFontFamily)?.stack ?? UI_FONT_FAMILIES[0].stack;
  const codeFont = CODE_FONT_FAMILIES.find((f) => f.id === prefs.codeFontFamily)?.stack ?? CODE_FONT_FAMILIES[0].stack;

  root.dataset.theme = prefs.themeId;
  root.dataset.colorMode = resolvedMode;
  root.style.setProperty("--memex-ui-scale", String(clampedScale));
  root.style.setProperty("--memex-ui-font-size", `${scaledUiPx}px`);
  root.style.setProperty("--memex-code-font-size", `${scaledCodePx}px`);
  root.style.setProperty("--memex-font-sans", uiFont);
  root.style.setProperty("--memex-font-mono", codeFont);
  root.style.fontSize = `${scaledUiPx}px`;

  (Object.keys(palette) as Array<keyof ThemePalette>).forEach((key) => {
    root.style.setProperty(`--memex-color-${key}`, hexToRgbChannels(palette[key]));
    root.style.setProperty(`--memex-hex-${key}`, palette[key]);
  });
}
