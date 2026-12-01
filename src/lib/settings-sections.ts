/**
 * Settings section metadata, kept out of the view so the section navigation and the
 * command palette derive their lists from the same source as the categories.
 */
export type SettingsCategoryId =
  | "general"
  | "models"
  | "runtime"
  | "workspace"
  | "integrations"
  | "account"
  | "all";

export interface SettingsCategoryMeta {
  id: SettingsCategoryId;
  label: string;
  subtitle: string;
  sections: string[];
}

export const SETTINGS_CATEGORIES: SettingsCategoryMeta[] = [
  {
    id: "general",
    label: "General & Appearance",
    subtitle: "Scale, density, Code workspace, updates & shortcuts",
    sections: ["Appearance & layout", "Memex Code", "App", "Keyboard Shortcuts"],
  },
  {
    id: "models",
    label: "Models & Providers",
    subtitle: "Cloud API keys, local LLMs, Ollama hosts & embeddings",
    sections: ["Model providers", "Local LLMs", "Model hosts", "Add or import a model", "Embeddings"],
  },
  {
    id: "runtime",
    label: "Runtime & Routing",
    subtitle: "Active profile, built-in Python runtime & GPU lanes",
    sections: ["Routing", "Built-in Memex runtime", "PocketPal phone access", "CLI and MCP bridge", "External agents", "GPU lanes"],
  },
  {
    id: "workspace",
    label: "Workspace & Safety",
    subtitle: "Permission mode, workspace roots & lifecycle hooks",
    sections: ["Permission Mode", "Workspace Roots", "Hooks"],
  },
  {
    id: "integrations",
    label: "Tools & Integrations",
    subtitle: "Skills, MCP servers, GitHub PRs, Unreal, Decomp & Chrome",
    sections: [
      "Skill Registry",
      "MCP Bridge",
      "Homelab MCP servers",
      "GitHub — Pull Requests",
      "Development Tool Setup",
      "decomp.wtf agents",
      "Browser Extension",
    ],
  },
  {
    id: "account",
    label: "Account & Access",
    subtitle: "User identity & administrator permissions",
    sections: ["Identity", "User permissions (administrator)"],
  },
];

export const SECTION_KEYWORDS: Record<string, string> = {
  "Appearance & layout": "text scale font zoom ui density compact comfortable reset layout panels theme colors accent background foreground dark light mode codex claude dracula catppuccin gruvbox ayu everforest github linear lobster contrast code font size",
  "Memex Code": "enable code mode ide developer workspace projects agents",
  "App": "version launch at login autostart updates check install friday cad bridge",
  "Keyboard Shortcuts": "hotkeys keybindings quick entry show window new conversation",
  "Model providers": "api keys openrouter anthropic openai google gemini nvidia github models vault",
  "Local LLMs": "ollama open webui comfyui hardware wizard discover local models",
  "Model hosts": "runtime nodes ollama lan servers vram engines",
  "Add or import a model": "download pull gguf modelfile ollama import",
  "Embeddings": "embedder vector memory mempalace nomic",
  "Routing": "profiles active profile internal lan external api base url agent runtime",
  "Built-in Memex runtime": "local harness python server bundled runtime pc",
  "PocketPal phone access": "PocketPal mobile phone Android paired bridge LAN assistant local model",
  "External agents": "Claude Code Codex external agent harness consent API key sandbox image",
  "CLI and MCP bridge": "memex command line CLI terminal MCP server Claude Code agents bridge lock file key",
  "GPU lanes": "gpu lanes role routing coordinator coder architect verifier",
  "Permission Mode": "trusted workspace ask approval security sandbox",
  "Workspace Roots": "allowed folders directories paths browse root",
  "Hooks": "pre post tool command lifecycle automation scripts",
  "Skill Registry": "skills agent flows plugins registry",
  "MCP Bridge": "model context protocol servers tools bridge",
  "Homelab MCP servers": "homelab MCP home lab docker server tools streamable http authentication",
  "GitHub — Pull Requests": "github git pull requests pr token oauth",
  "Development Tool Setup": "unreal engine gamedev build tools",
  "decomp.wtf agents": "decomp reverse engineering matching",
  "Browser Extension": "chrome extension id native messaging bridge",
  "Identity": "user name email account login organization",
  "User permissions (administrator)": "admin roles feature flags access control",
};

export function categoryForSectionTitle(title: string): SettingsCategoryId {
  const found = SETTINGS_CATEGORIES.find((cat) =>
    cat.sections.some((s) => s.toLowerCase() === title.toLowerCase()),
  );
  return found?.id ?? "general";
}

/** Section titles in category order. The administrator-only section is not a jump target. */
export function settingsSectionTitles(): string[] {
  return SETTINGS_CATEGORIES.flatMap((c) => c.sections).filter((t) => t !== "User permissions (administrator)");
}

// A palette jump has to survive the Settings view not being mounted yet, so the target
// is parked here and the view claims it on mount (or hears the event while mounted).
export const SETTINGS_JUMP_EVENT = "memex:settings-jump";
let pendingSettingsSection: string | null = null;

export function requestSettingsSection(title: string): void {
  pendingSettingsSection = title;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SETTINGS_JUMP_EVENT, { detail: title }));
}

export function consumePendingSettingsSection(): string | null {
  const title = pendingSettingsSection;
  pendingSettingsSection = null;
  return title;
}

export interface SettingsSectionHit {
  title: string;
  category: string;
}

/** Sections whose title (best), category, or keywords contain every word of the query. */
export function searchSettingsSections(query: string, limit = 5): SettingsSectionHit[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const hits: Array<SettingsSectionHit & { score: number }> = [];
  for (const title of settingsSectionTitles()) {
    const category = SETTINGS_CATEGORIES.find((c) => c.id === categoryForSectionTitle(title));
    const lowerTitle = title.toLowerCase();
    const haystack = `${lowerTitle} ${category?.label ?? ""} ${category?.subtitle ?? ""} ${SECTION_KEYWORDS[title] ?? ""}`.toLowerCase();
    if (!words.every((w) => haystack.includes(w))) continue;
    hits.push({ title, category: category?.label ?? "Settings", score: words.every((w) => lowerTitle.includes(w)) ? 2 : 1 });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit).map(({ title, category }) => ({ title, category }));
}
