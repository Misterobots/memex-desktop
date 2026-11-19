import { useShallow } from "zustand/react/shallow";
import { createContext, useContext, useId, useEffect, useState, useCallback, useMemo, useRef } from "react";
import { requestSandbox } from "../shared/SandboxSetup";
import { desktop, type RuntimeProfile, type ShortcutConfig } from "../../lib/desktop";
import { useStore } from "../../lib/store";
import {
  WORKSPACE_THEME_PRESETS,
  UI_FONT_FAMILIES,
  CODE_FONT_FAMILIES,
  DEFAULT_APPEARANCE,
  getThemePreset,
  normalizeHex,
  resolveEffectivePalette,
  type ThemeColorMode,
  type UiFontFamilyId,
  type CodeFontFamilyId,
} from "../../lib/workspace-themes";
import { SkillRegistry } from "../settings/SkillRegistry";
import { McpBridge } from "../settings/McpBridge";
import { DecompConnect } from "../settings/DecompConnect";
import { SettingsSectionNavigation, settingsSectionId } from "../settings/SettingsSectionNavigation";
import { ShortcutCapture } from "../settings/ShortcutCapture";
import { GitHubPushConnect } from "../settings/GitHubPushConnect";
import { Hooks } from "../settings/Hooks";
import { UnrealEngineSetup } from "../setup/UnrealEngineSetup";
import { RuntimeNodes } from "../settings/RuntimeNodes";
import { ModelProviders } from "../settings/ModelProviders";
import { AddModel } from "../settings/AddModel";
import { GpuLanesSection } from "../settings/GpuLanesSection";
import { EmbedderChoice } from "../settings/EmbedderChoice";
import { PocketPalBridge } from "../settings/PocketPalBridge";
import { ExternalMcpServers } from "../settings/ExternalMcpServers";
import { UserPermissionsView } from "./UserPermissionsView";
import { confirmReloadWithUnsavedEdits } from "../../lib/editorBufferStore";
import { IDENTITY_CHANGED_EVENT, getMyPermissions } from "../../lib/user-permissions";

// ---------------------------------------------------------------------------
// Categories & Search Metadata
// ---------------------------------------------------------------------------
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
    sections: ["Routing", "Built-in Memex runtime", "PocketPal phone access", "GPU lanes"],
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

const SECTION_KEYWORDS: Record<string, string> = {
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function Section({ title, categoryBadge, children }: {
  title: string;
  categoryBadge?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={settingsSectionId(title)} className="scroll-mt-20 border border-border/60 bg-surface/50 rounded-xl overflow-hidden shadow-sm">
      <div className="px-4 py-2.5 bg-surface2/60 border-b border-border/40 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">{title}</h3>
        {categoryBadge && (
          <span className="rounded-full border border-border/50 bg-canvas/60 px-2 py-0.5 text-[10px] font-medium text-muted">
            {categoryBadge}
          </span>
        )}
      </div>
      <div className="p-4 space-y-3">{children}</div>
    </section>
  );
}

/** Lets a control inside a Row take the row's visible label as its accessible name. */
const RowLabelContext = createContext<string | undefined>(undefined);

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  const labelId = useId();
  return (
    <RowLabelContext.Provider value={labelId}>
      <div className="flex items-start justify-between gap-4">
        <span id={labelId} className="text-sm text-text/80 pt-0.5 min-w-[140px]">{label}</span>
        <div className="flex-1">{children}</div>
      </div>
    </RowLabelContext.Provider>
  );
}

function Input({ value, onChange, placeholder, error, className = "", label, type }: {
  value: string; onChange: (v: string) => void;
  placeholder?: string; error?: string; className?: string; label?: string; type?: string;
}) {
  const rowLabel = useContext(RowLabelContext);
  const errorId = useId();
  return (
    <div>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label ?? (rowLabel ? undefined : placeholder)}
        aria-labelledby={label ? undefined : rowLabel}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={`w-full px-3 py-1.5 rounded-lg bg-surface2 border text-sm text-text
          focus:outline-none focus:ring-1 focus:ring-accent/60
          ${error ? "border-red-500/60" : "border-border/60"}
          ${className}`}
      />
      {error && <p id={errorId} className="mt-1 text-xs text-red-400">{error}</p>}
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  const rowLabel = useContext(RowLabelContext);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={label ? undefined : rowLabel}
      onClick={() => onChange(!checked)}
      className={`w-10 h-5.5 rounded-full transition-colors flex-shrink-0 relative
        ${checked ? "bg-accent" : "bg-surface2 border border-border/60"}`}
    >
      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all
        ${checked ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

export function IdentitySection({ categoryBadge }: { categoryBadge?: string } = {}) {
  const bridge = desktop();
  const [uid, setUid] = useState("");
  const [saved, setSaved] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let alive = true;
    bridge?.identity?.get().then((value: string) => { if (alive) { setUid(value); setSaved(value); } }).catch(() => {});
    return () => { alive = false; };
  }, [bridge]);
  if (!bridge?.identity) return null;
  const save = async () => {
    const next = uid.trim() || "desktop";
    try {
      await bridge.identity.set(next);
      setUid(next); setSaved(next);
      window.dispatchEvent(new Event(IDENTITY_CHANGED_EVENT));
      setNotice("Identity saved.");
    } catch { setNotice("Could not save the identity."); }
  };
  return (
    <Section title="Identity" categoryBadge={categoryBadge}>
      <Row label="Your identity">
        <div className="flex gap-2">
          <input
            aria-label="Your identity"
            value={uid}
            onChange={(e) => { setUid(e.target.value); setNotice(""); }}
            placeholder="alice@example.com or leave blank"
            className="w-64 px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm text-text focus:outline-none focus:ring-1 focus:ring-accent/60"
          />
          <button
            onClick={save}
            disabled={uid.trim() === saved.trim()}
            className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80 disabled:opacity-40"
          >Save</button>
        </div>
      </Row>
      {notice && <p role="status" className="text-xs text-accent -mt-1">{notice}</p>}
      <p className="text-xs text-muted -mt-1">
        Sent to the Memex backend as your user name, which decides what you may use. It is a label, not a password:
        sign-in and admin rights come from your organisation's login, if it has one.
      </p>
    </Section>
  );
}

/** Per-user permissions. Only an administrator (as the backend decides) ever sees this. */
export function AdminSection({ categoryBadge }: { categoryBadge?: string } = {}) {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = () => getMyPermissions().then((p) => { if (alive) setIsAdmin(Boolean(p.is_admin)); }).catch(() => { if (alive) setIsAdmin(false); });
    void check();
    window.addEventListener(IDENTITY_CHANGED_EVENT, check);
    return () => { alive = false; window.removeEventListener(IDENTITY_CHANGED_EVENT, check); };
  }, []);
  if (!isAdmin) return null;
  return (
    <Section title="User permissions (administrator)" categoryBadge={categoryBadge}>
      <UserPermissionsView />
    </Section>
  );
}

function CodeModeSection({ categoryBadge }: { categoryBadge?: string }) {
  const { codeEnabled, setCodeEnabled, featureFlags } = useStore(useShallow((s) => ({ codeEnabled: s.codeEnabled, setCodeEnabled: s.setCodeEnabled, featureFlags: s.featureFlags })));
  const revoked = featureFlags?.code === false;
  return (
    <Section title="Memex Code" categoryBadge={categoryBadge}>
      <Row label="Enable Code">
        <Toggle checked={codeEnabled && !revoked} onChange={(value) => { if (!revoked) { setCodeEnabled(value); if (value) requestSandbox(); } }} />
      </Row>
      {revoked && <p role="status" className="text-xs text-muted -mt-1">Code has been turned off for your account by an administrator.</p>}
      <p className="text-xs text-muted -mt-1">
        Adds a Code mode for working in project folders, with its own projects, agents, skills and pull requests.
        Leave it off if you only want to chat; Chat stays the same either way.
      </p>
    </Section>
  );
}

function ColorSwatchInput({
  label,
  value,
  isCustom,
  onChange,
  onClear,
}: {
  label: string;
  value: string;
  isCustom: boolean;
  onChange: (hex: string) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState(value.toUpperCase());
  useEffect(() => {
    setDraft(value.toUpperCase());
  }, [value]);

  const commitDraft = (raw: string) => {
    const norm = normalizeHex(raw.startsWith("#") ? raw : `#${raw}`);
    if (norm) {
      onChange(norm);
      setDraft(norm.toUpperCase());
    } else {
      setDraft(value.toUpperCase());
    }
  };

  return (
    <div className="flex items-center justify-end gap-2">
      {isCustom && (
        <button
          type="button"
          onClick={onClear}
          title={`Reset ${label} to theme default`}
          className="text-[0.714rem] text-muted hover:text-accent px-1.5 py-0.5 rounded border border-border/50 bg-surface2/50"
        >
          Reset
        </button>
      )}
      <div className="flex items-center gap-2 rounded-full border border-border/70 bg-surface2/70 px-2.5 py-1">
        <label className="relative flex h-4 w-4 cursor-pointer items-center justify-center rounded-full border border-white/20 shadow-inner overflow-hidden" style={{ backgroundColor: value }}>
          <span className="sr-only">{label} color picker</span>
          <input
            type="color"
            aria-label={`${label} color`}
            value={normalizeHex(value) ?? "#000000"}
            onChange={(e) => onChange(e.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
        <input
          type="text"
          aria-label={`${label} hex`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={(e) => commitDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitDraft((e.target as HTMLInputElement).value);
          }}
          className="w-[4.75rem] bg-transparent font-mono text-xs uppercase text-text focus:outline-none"
        />
      </div>
    </div>
  );
}

function ModePreviewCard({
  mode,
  active,
  onClick,
}: {
  mode: ThemeColorMode;
  active: boolean;
  onClick: () => void;
}) {
  const label = mode === "system" ? "System" : mode === "light" ? "Light" : "Dark";
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={`${label} mode`}
      onClick={onClick}
      className={`group flex flex-col items-center gap-1.5 rounded-xl p-1.5 border transition-all ${
        active
          ? "border-accent ring-2 ring-accent/30 bg-accent/10"
          : "border-border/60 bg-surface2/40 hover:border-border"
      }`}
    >
      <div className="relative h-12 w-20 overflow-hidden rounded-lg border border-border/60 flex">
        {mode === "system" ? (
          <>
            <div className="w-1/2 bg-[#f8fafc] p-1.5 flex flex-col gap-1 border-r border-slate-300">
              <div className="h-1.5 w-6 rounded-full bg-slate-300" />
              <div className="h-1.5 w-8 rounded-full bg-blue-500/80" />
              <div className="mt-auto h-2 w-full rounded bg-slate-200" />
            </div>
            <div className="w-1/2 bg-[#0f141c] p-1.5 flex flex-col gap-1">
              <div className="h-1.5 w-5 rounded-full bg-slate-700" />
              <div className="h-1.5 w-7 rounded-full bg-teal-400/80" />
              <div className="mt-auto h-2 w-full rounded bg-slate-800" />
            </div>
          </>
        ) : mode === "light" ? (
          <div className="w-full bg-[#f8fafc] p-1.5 flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
              <div className="h-1.5 w-8 rounded-full bg-slate-300" />
            </div>
            <div className="h-1.5 w-12 rounded-full bg-blue-500/80" />
            <div className="mt-auto h-2.5 w-full rounded bg-slate-200 border border-slate-300" />
          </div>
        ) : (
          <div className="w-full bg-[#0f141c] p-1.5 flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-slate-600" />
              <div className="h-1.5 w-8 rounded-full bg-slate-700" />
            </div>
            <div className="h-1.5 w-12 rounded-full bg-teal-400/80" />
            <div className="mt-auto h-2.5 w-full rounded bg-slate-800 border border-slate-700" />
          </div>
        )}
      </div>
      <span className={`text-[0.714rem] font-medium ${active ? "text-accent" : "text-muted group-hover:text-text"}`}>
        {label}
      </span>
    </button>
  );
}

function AppearanceLayoutSection({ categoryBadge }: { categoryBadge?: string } = {}) {
  const {
    uiScale,
    uiDensity,
    appearance: rawAppearance,
    setUiScale,
    setUiDensity,
    setAppearance,
    resetAppearanceColors,
  } = useStore(useShallow((s) => ({ uiScale: s.uiScale, uiDensity: s.uiDensity, appearance: s.appearance, setUiScale: s.setUiScale, setUiDensity: s.setUiDensity, setAppearance: s.setAppearance, resetAppearanceColors: s.resetAppearanceColors })));
  const appearance = { ...DEFAULT_APPEARANCE, ...rawAppearance };
  const activePreset = getThemePreset(appearance.themeId);
  const { palette } = useMemo(() => resolveEffectivePalette(appearance), [appearance]);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(true);
  const [themeNotice, setThemeNotice] = useState("");
  const [resetNotice, setResetNotice] = useState("");
  const themeMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!themeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!themeMenuRef.current?.contains(e.target as Node)) setThemeMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setThemeMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [themeMenuOpen]);

  const hasCustomColors = Boolean(
    appearance.customAccent ||
      appearance.customBackground ||
      appearance.customSurface ||
      appearance.customForeground,
  );

  const selectThemePreset = (themeId: string) => {
    setAppearance({
      themeId,
      customAccent: undefined,
      customBackground: undefined,
      customSurface: undefined,
      customForeground: undefined,
    });
    setThemeMenuOpen(false);
    setThemeNotice(`Applied ${getThemePreset(themeId).label} theme`);
    window.setTimeout(() => setThemeNotice(""), 2000);
  };

  const copyThemeConfig = async () => {
    const payload = JSON.stringify(
      {
        themeId: appearance.themeId,
        mode: appearance.mode,
        accent: palette.accent,
        background: palette.canvas,
        surface: palette.surface,
        foreground: palette.text,
        uiFontFamily: appearance.uiFontFamily,
        codeFontFamily: appearance.codeFontFamily,
        uiFontSize: appearance.uiFontSize,
        codeFontSize: appearance.codeFontSize,
        contrast: appearance.contrast,
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(payload);
      setThemeNotice("Theme JSON copied to clipboard");
    } catch {
      setThemeNotice("Clipboard unavailable");
    }
    window.setTimeout(() => setThemeNotice(""), 2000);
  };

  const importThemeConfig = async () => {
    try {
      const raw = await navigator.clipboard.readText();
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const patch: Partial<typeof appearance> = {};
      if (typeof parsed.themeId === "string") patch.themeId = parsed.themeId;
      if (parsed.mode === "system" || parsed.mode === "light" || parsed.mode === "dark") patch.mode = parsed.mode;
      if (typeof parsed.accent === "string" && normalizeHex(parsed.accent)) patch.customAccent = normalizeHex(parsed.accent);
      if (typeof parsed.background === "string" && normalizeHex(parsed.background)) patch.customBackground = normalizeHex(parsed.background);
      if (typeof parsed.surface === "string" && normalizeHex(parsed.surface)) patch.customSurface = normalizeHex(parsed.surface);
      if (typeof parsed.foreground === "string" && normalizeHex(parsed.foreground)) patch.customForeground = normalizeHex(parsed.foreground);
      if (typeof parsed.uiFontSize === "number") patch.uiFontSize = Math.min(20, Math.max(11, parsed.uiFontSize));
      if (typeof parsed.codeFontSize === "number") patch.codeFontSize = Math.min(18, Math.max(10, parsed.codeFontSize));
      if (typeof parsed.contrast === "number") patch.contrast = Math.min(100, Math.max(30, parsed.contrast));
      setAppearance(patch);
      setThemeNotice("Imported theme from clipboard");
    } catch {
      setThemeNotice("Copy a valid theme JSON to clipboard first");
    }
    window.setTimeout(() => setThemeNotice(""), 2500);
  };

  const resetLayout = () => {
    if (!window.confirm("Reset saved panel sizes and Agent Dock state for every workspace?")) return;
    const keys = Object.keys(window.localStorage);
    keys.filter((key) => key.startsWith("memex.layout.")).forEach((key) => window.localStorage.removeItem(key));
    setResetNotice("Saved panel sizes reset. Reloading…");
    if (!confirmReloadWithUnsavedEdits()) { setResetNotice("Saved panel sizes reset. Reload the app to apply."); return; }
    window.setTimeout(() => window.location.reload(), 150);
  };

  const defaultPresets = WORKSPACE_THEME_PRESETS.filter((p) => p.group === "default");
  const codexPresets = WORKSPACE_THEME_PRESETS.filter((p) => p.group === "codex");

  return (
    <Section title="Appearance & layout" categoryBadge={categoryBadge}>
      <div className="space-y-4">
        {/* Visual style group */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-text/90">Visual style</span>
            {themeNotice && (
              <span role="status" className="text-xs text-accent">
                {themeNotice}
              </span>
            )}
          </div>

          {/* Mode card row */}
          <div className="rounded-xl border border-border/60 bg-canvas/50 px-4 py-3 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-text">Mode</div>
              <div className="text-xs text-muted">Choose dark, light, or match your system</div>
            </div>
            <div className="flex items-center gap-2.5" role="radiogroup" aria-label="Color mode">
              {(["system", "light", "dark"] as const).map((m) => (
                <ModePreviewCard
                  key={m}
                  mode={m}
                  active={appearance.mode === m}
                  onClick={() => setAppearance({ mode: m })}
                />
              ))}
            </div>
          </div>

          {/* Theme + Color customization card */}
          <div className="rounded-xl border border-border/60 bg-canvas/50 divide-y divide-border/40">
            {/* Theme selector */}
            <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-text">Theme</div>
                <div className="text-xs text-muted">{activePreset.description}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void importThemeConfig()}
                  title="Import theme JSON from clipboard"
                  aria-label="Import theme JSON from clipboard"
                  className="p-2 rounded-lg border border-border/60 bg-surface2/60 text-muted hover:text-text hover:bg-surface2 transition-colors"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M8 2v8m0 0L5 7m3 3 3-3M3 13h10" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => void copyThemeConfig()}
                  title="Copy theme JSON to clipboard"
                  aria-label="Copy theme JSON to clipboard"
                  className="p-2 rounded-lg border border-border/60 bg-surface2/60 text-muted hover:text-text hover:bg-surface2 transition-colors"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <rect x="5" y="5" width="8" height="8" rx="1.5" />
                    <path d="M3 11V3.5A.5.5 0 0 1 3.5 3H11" strokeLinecap="round" />
                  </svg>
                </button>

                <div ref={themeMenuRef} className="relative">
                  <button
                    type="button"
                    aria-label="Select theme preset"
                    aria-expanded={themeMenuOpen}
                    onClick={() => setThemeMenuOpen((o) => !o)}
                    className="flex items-center gap-2.5 rounded-full border border-border/70 bg-surface2/80 px-3 py-1.5 text-xs font-medium text-text hover:border-accent/60 transition-colors min-w-[165px] justify-between"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[0.65rem] font-bold border border-white/10"
                        style={{ backgroundColor: activePreset.badgeBg, color: activePreset.badgeColor }}
                      >
                        Aa
                      </span>
                      <span>{activePreset.label}</span>
                      {hasCustomColors && <span className="text-[0.65rem] text-accent">(custom)</span>}
                    </span>
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M2 3.5l3 3 3-3" />
                    </svg>
                  </button>

                  {themeMenuOpen && (
                    <div
                      role="listbox"
                      aria-label="Built-in themes"
                      className="absolute right-0 mt-1.5 w-64 max-h-80 overflow-y-auto rounded-xl border border-border/80 bg-surface shadow-2xl z-50 py-1.5 backdrop-blur-md"
                    >
                      <div className="px-3 py-1 text-[0.68rem] font-semibold uppercase tracking-wider text-faint">
                        Built-in themes
                      </div>
                      {defaultPresets.map((preset) => {
                        const selected = preset.id === appearance.themeId && !hasCustomColors;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            role="option"
                            aria-selected={preset.id === appearance.themeId}
                            onClick={() => selectThemePreset(preset.id)}
                            className={`w-full flex items-center justify-between px-3 py-1.5 text-xs transition-colors ${
                              preset.id === appearance.themeId ? "bg-accent/15 text-text font-medium" : "text-text/85 hover:bg-surface2/70"
                            }`}
                          >
                            <span className="flex items-center gap-2.5">
                              <span
                                aria-hidden
                                className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[0.65rem] font-bold border border-white/10"
                                style={{ backgroundColor: preset.badgeBg, color: preset.badgeColor }}
                              >
                                Aa
                              </span>
                              <span>{preset.label}</span>
                            </span>
                            {(selected || preset.id === appearance.themeId) && (
                              <span className="text-accent">✓</span>
                            )}
                          </button>
                        );
                      })}

                      <div className="my-1 border-t border-border/50" />
                      <div className="px-3 py-1 text-[0.68rem] font-semibold uppercase tracking-wider text-faint">
                        Codex &amp; Claude Code themes
                      </div>
                      {codexPresets.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          role="option"
                          aria-selected={preset.id === appearance.themeId}
                          onClick={() => selectThemePreset(preset.id)}
                          className={`w-full flex items-center justify-between px-3 py-1.5 text-xs transition-colors ${
                            preset.id === appearance.themeId ? "bg-accent/15 text-text font-medium" : "text-text/85 hover:bg-surface2/70"
                          }`}
                        >
                          <span className="flex items-center gap-2.5">
                            <span
                              aria-hidden
                              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[0.65rem] font-bold border border-white/10"
                              style={{ backgroundColor: preset.badgeBg, color: preset.badgeColor }}
                            >
                              Aa
                            </span>
                            <span>{preset.label}</span>
                          </span>
                          {preset.id === appearance.themeId && <span className="text-accent">✓</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Quick theme pills strip for one-click exploration */}
            <div className="px-4 py-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar bg-surface/40">
              {WORKSPACE_THEME_PRESETS.map((preset) => {
                const isSelected = preset.id === appearance.themeId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => selectThemePreset(preset.id)}
                    className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs shrink-0 transition-colors ${
                      isSelected
                        ? "border-accent/60 bg-accent/15 text-text font-medium"
                        : "border-border/50 bg-surface2/40 text-muted hover:text-text hover:border-border"
                    }`}
                  >
                    <span
                      aria-hidden
                      className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[0.6rem] font-bold"
                      style={{ backgroundColor: preset.badgeBg, color: preset.badgeColor }}
                    >
                      Aa
                    </span>
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Accent color */}
            <div className="px-4 py-2.5 flex items-center justify-between gap-4">
              <span className="text-sm text-text/90">Accent</span>
              <ColorSwatchInput
                label="Accent"
                value={palette.accent}
                isCustom={Boolean(appearance.customAccent)}
                onChange={(hex) => setAppearance({ customAccent: hex })}
                onClear={() => setAppearance({ customAccent: undefined })}
              />
            </div>

            {/* Background color */}
            <div className="px-4 py-2.5 flex items-center justify-between gap-4">
              <span className="text-sm text-text/90">Background</span>
              <ColorSwatchInput
                label="Background"
                value={palette.canvas}
                isCustom={Boolean(appearance.customBackground)}
                onChange={(hex) => setAppearance({ customBackground: hex })}
                onClear={() => setAppearance({ customBackground: undefined })}
              />
            </div>

            {/* Surface / Composer color */}
            <div className="px-4 py-2.5 flex items-center justify-between gap-4">
              <span className="text-sm text-text/90">Composer &amp; surface</span>
              <ColorSwatchInput
                label="Surface"
                value={palette.surface}
                isCustom={Boolean(appearance.customSurface)}
                onChange={(hex) => setAppearance({ customSurface: hex })}
                onClear={() => setAppearance({ customSurface: undefined })}
              />
            </div>

            {/* Foreground color */}
            <div className="px-4 py-2.5 flex items-center justify-between gap-4">
              <span className="text-sm text-text/90">Foreground</span>
              <ColorSwatchInput
                label="Foreground"
                value={palette.text}
                isCustom={Boolean(appearance.customForeground)}
                onChange={(hex) => setAppearance({ customForeground: hex })}
                onClear={() => setAppearance({ customForeground: undefined })}
              />
            </div>

            {/* Font selector */}
            <div className="px-4 py-2.5 flex items-center justify-between gap-4">
              <span className="text-sm text-text/90">Font</span>
              <select
                aria-label="UI font family"
                value={appearance.uiFontFamily}
                onChange={(e) => setAppearance({ uiFontFamily: e.target.value as UiFontFamilyId })}
                className="rounded-full border border-border/70 bg-surface2/80 px-3 py-1 text-xs text-text focus:outline-none focus:border-accent"
              >
                {UI_FONT_FAMILIES.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>

            {hasCustomColors && (
              <div className="px-4 py-2 flex items-center justify-between bg-surface2/30 text-xs">
                <span className="text-muted">Custom color overrides are active on top of {activePreset.label}.</span>
                <button
                  type="button"
                  onClick={resetAppearanceColors}
                  className="text-accent hover:underline font-medium"
                >
                  Reset colors to {activePreset.label}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Live Code composer & stream preview */}
        <div
          aria-label="Workspace theme preview"
          className="rounded-xl border border-border/70 bg-canvas p-3.5 space-y-2.5 shadow-inner"
        >
          <div className="flex items-center justify-between text-[0.714rem] text-muted">
            <span className="font-medium uppercase tracking-wider text-faint">Live Code stream &amp; composer preview</span>
            <span className="font-mono text-accent">{activePreset.label} · {Math.round(uiScale * 100)}%</span>
          </div>
          <div className="flex justify-end">
            <div className="rounded-2xl rounded-tr-md bg-userbubble px-3 py-1.5 text-xs text-text">
              Inspect the BFRES header and verify the FMDL offset table.
            </div>
          </div>
          <div className="flex gap-2.5 items-start">
            <div className="h-6 w-6 rounded-full bg-accent/15 border border-accent/30 flex items-center justify-center shrink-0 mt-0.5">
              <span aria-hidden className="text-accent text-xs">◈</span>
            </div>
            <div className="flex-1 min-w-0 space-y-1.5">
              <p className="text-xs text-text leading-relaxed">
                Verified the header magic and checked <code className="rounded bg-surface2 px-1 py-0.5 text-accent font-mono">BfresReader.cpp</code>.
              </p>
              <div className="rounded-lg border border-border/80 bg-terminal px-2.5 py-1.5 font-mono [font-size:var(--memex-code-font-size,0.8928rem)] text-text/90 flex items-center justify-between">
                <span><span className="text-accent font-bold">$</span> ctest --output-on-failure</span>
                <span className="rounded bg-green/15 px-1.5 py-0.5 text-[0.68rem] text-green font-sans">exit 0</span>
              </div>
            </div>
          </div>
        </div>

        {/* Scale & Typography Controls */}
        <Row label="Text scale">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Text scale">
            {[0.9, 1, 1.1, 1.25].map((scale) => (
              <button
                key={scale}
                aria-pressed={uiScale === scale}
                onClick={() => setUiScale(scale)}
                className={`px-3 py-1 rounded-lg text-sm border transition-colors ${uiScale === scale
                  ? "border-accent/50 bg-accent/10 text-accent"
                  : "border-border/40 bg-surface2/40 text-muted hover:text-text"}`}
              >{Math.round(scale * 100)}%</button>
            ))}
          </div>
        </Row>
        <p className="text-xs text-muted -mt-1">
          Scales the app chrome, composer, simulated terminals, and stream text proportionally. Generated files and previews keep their own sizing.
        </p>

        <Row label="UI density">
          <div className="flex gap-2" role="group" aria-label="UI density">
            {(["comfortable", "compact"] as const).map((density) => (
              <button
                key={density}
                aria-pressed={uiDensity === density}
                onClick={() => setUiDensity(density)}
                className={`px-3 py-1 rounded-lg text-sm border capitalize transition-colors ${uiDensity === density
                  ? "border-accent/50 bg-accent/10 text-accent"
                  : "border-border/40 bg-surface2/40 text-muted hover:text-text"}`}
              >{density}</button>
            ))}
          </div>
        </Row>

        {/* Advanced typography & contrast section matching Codex appearance controls */}
        <div className="pt-1">
          <button
            type="button"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((o) => !o)}
            className="flex items-center gap-1.5 text-xs font-medium text-muted hover:text-text"
          >
            <span>Advanced</span>
            <span className={`transition-transform ${advancedOpen ? "rotate-90" : ""}`}>›</span>
          </button>

          {advancedOpen && (
            <div className="mt-2.5 rounded-xl border border-border/60 bg-canvas/50 divide-y divide-border/40">
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-text">UI font size</div>
                  <div className="text-xs text-muted">Adjust the base size used for Memex stream and controls (scaled by Text scale)</div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    aria-label="UI font size"
                    min={11}
                    max={20}
                    step={1}
                    value={appearance.uiFontSize}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (!Number.isNaN(val)) setAppearance({ uiFontSize: Math.min(20, Math.max(11, val)) });
                    }}
                    className="w-16 rounded-lg border border-border/70 bg-surface2 px-2.5 py-1 text-sm text-text text-right font-mono focus:outline-none focus:border-accent"
                  />
                  <span className="text-xs text-muted">px</span>
                </div>
              </div>

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-text">Code font size</div>
                  <div className="text-xs text-muted">Adjust the base size used for code blocks, simulated terminals, and diffs</div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    aria-label="Code font size"
                    min={10}
                    max={18}
                    step={0.5}
                    value={appearance.codeFontSize}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (!Number.isNaN(val)) setAppearance({ codeFontSize: Math.min(18, Math.max(10, val)) });
                    }}
                    className="w-16 rounded-lg border border-border/70 bg-surface2 px-2.5 py-1 text-sm text-text text-right font-mono focus:outline-none focus:border-accent"
                  />
                  <span className="text-xs text-muted">px</span>
                </div>
              </div>

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-text">Code font</div>
                  <div className="text-xs text-muted">Monospace font for terminals, code blocks, and file diffs</div>
                </div>
                <select
                  aria-label="Code font family"
                  value={appearance.codeFontFamily}
                  onChange={(e) => setAppearance({ codeFontFamily: e.target.value as CodeFontFamilyId })}
                  className="rounded-full border border-border/70 bg-surface2/80 px-3 py-1 text-xs text-text focus:outline-none focus:border-accent"
                >
                  {CODE_FONT_FAMILIES.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-text">Contrast</div>
                  <div className="text-xs text-muted">Adjust surface border definition across panels and cards</div>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    aria-label="Contrast"
                    min={30}
                    max={100}
                    value={appearance.contrast}
                    onChange={(e) => setAppearance({ contrast: Number(e.target.value) })}
                    className="w-28 accent-accent cursor-pointer"
                  />
                  <span className="w-7 text-right font-mono text-xs text-muted">{appearance.contrast}</span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-border/40 bg-surface2/30 px-3 py-2.5 text-xs text-muted space-y-1">
          <p className="text-text/80">Resizable panels</p>
          <p>Explorer, bottom tools, Pioneers, and Agent Dock can be dragged at their edges. Their sizes and dock mode are remembered independently for each workspace.</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={resetLayout}
            className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80"
          >Reset saved layout</button>
          {resetNotice && <span className="text-xs text-accent">{resetNotice}</span>}
        </div>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Profile editor
// ---------------------------------------------------------------------------
function ProfileEditor({
  profile,
  onSave,
  onCancel,
}: {
  profile: Partial<RuntimeProfile>;
  onSave:  (p: Partial<RuntimeProfile>) => void;
  onCancel: () => void;
}) {
  const [type, setType]   = useState<"internal" | "external">(profile.providerType ?? "internal");
  const [name, setName]   = useState(profile.name ?? "");
  const [ar,   setAr]     = useState(profile.agentRuntime ?? "");
  const [mp,   setMp]     = useState(profile.mempalace ?? "");
  const [ol,   setOl]     = useState(profile.ollama ?? "");
  const [key,  setKey]    = useState(profile.apiKey ?? "");
  const [errs, setErrs]   = useState<Record<string, string>>({});

  const validate = () => {
    const e: Record<string, string> = {};
    if (!name.trim())      e.name = "Name is required";
    if (!ar.trim())        e.ar   = type === "external" ? "Base URL is required" : "Agent Runtime URL is required";
    else try { new URL(ar); } catch { e.ar = "Must be a valid URL (e.g. https://…)"; }
    if (type === "internal") {
      if (!mp.trim())      e.mp   = "MemPalace URL is required";
      else try { new URL(mp); } catch { e.mp = "Must be a valid URL"; }
      if (ol) try { new URL(ol); } catch { e.ol = "Must be a valid URL or empty"; }
    }
    setErrs(e);
    return Object.keys(e).length === 0;
  };

  return (
    <div className="space-y-2 p-3 border border-accent/30 rounded-lg bg-surface2/40">
      <div className="flex gap-2 pb-1">
        {(["internal", "external"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setType(t)}
            className={`px-3 py-1 rounded-lg text-sm border capitalize transition-colors
              ${type === t
                ? "border-accent/50 bg-accent/10 text-accent"
                : "border-border/40 bg-surface2/40 text-muted hover:text-text"}`}
          >{t === "internal" ? "Internal (LAN)" : "External (API)"}</button>
        ))}
      </div>
      <Input value={name} onChange={setName} placeholder="Profile name" error={errs.name} />
      {type === "internal" ? (
        <>
          <Input value={ar} onChange={setAr} placeholder="Agent Runtime URL (http://…:8008)" error={errs.ar} />
          <Input value={mp} onChange={setMp} placeholder="MemPalace URL (http://…:8200)" error={errs.mp} />
          <Input value={ol} onChange={setOl} placeholder="Ollama URL (optional)" error={errs.ol} />
        </>
      ) : (
        <>
          <Input value={ar} onChange={setAr} placeholder="Base URL (https://api.example.com)" error={errs.ar} />
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="API key"
            aria-label="API key"
            autoComplete="off"
            className="w-full px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm text-text
              focus:outline-none focus:ring-1 focus:ring-accent/60"
          />
          <p className="text-[11px] text-muted">Stored encrypted at rest via your OS keychain.</p>
        </>
      )}
      <div className="flex gap-2 pt-1">
        <button
          onClick={() => {
            if (!validate()) return;
            onSave({
              ...profile,
              name,
              providerType: type,
              agentRuntime: ar,
              mempalace:    type === "internal" ? mp : "",
              ollama:       type === "internal" ? (ol || undefined) : undefined,
              apiKey:       type === "external" ? (key || undefined) : undefined,
            });
          }}
          className="px-3 py-1 rounded-lg bg-accent text-white text-sm hover:bg-accent/80"
        >Save</button>
        <button onClick={onCancel} className="px-3 py-1 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80">
          Cancel
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Web Settings-lite — shown when there is no Electron bridge (mobile/web app).
// Surfaces connection status instead of a dead "Desktop only" screen.
// ---------------------------------------------------------------------------
function WebSettings() {
  const { connections, selectedModel } = useStore(useShallow((s) => ({ connections: s.connections, selectedModel: s.selectedModel })));
  const backends: Array<[string, string]> = [
    ["Agent Runtime",       connections.agentRuntime],
    ["Memory (MemPalace)",  connections.mempalace],
    ["Ollama",              connections.ollama],
  ];

  return (
    <div className="flex-1 overflow-y-auto">
    <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6 space-y-5">
      <AppearanceLayoutSection />
      <Section title="Connection">
        <div className="space-y-1.5">
          {backends.map(([label, state]) => (
            <Row key={label} label={label}>
              <span className="flex items-center gap-2 text-sm">
                <span className={`w-2 h-2 rounded-full ${
                  state === "connected" ? "bg-green" : state === "checking" ? "bg-yellow" : "bg-red"
                }`} />
                <span className="text-text/80 capitalize">{state}</span>
              </span>
            </Row>
          ))}
          <Row label="Model"><span className="text-sm font-mono text-text/80">{selectedModel}</span></Row>
        </div>
      </Section>

      <Section title="Desktop App">
        <p className="text-sm text-muted">
          Runtime profiles, permission modes, workspace roots, keyboard shortcuts, and the
          skill registry are managed in the Memex Desktop app.
        </p>
      </Section>
    </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main SettingsView
// ---------------------------------------------------------------------------
export function SettingsView() {
  const bridge = desktop();

  // ── Navigation & search ───────────────────────────────────────────────────
  const [selectedCategory, setSelectedCategory] = useState<SettingsCategoryId>("general");
  const [searchQuery, setSearchQuery] = useState("");

  // ── Profiles ──────────────────────────────────────────────────────────────
  const [profiles,         setProfiles]       = useState<RuntimeProfile[]>([]);
  const [activeProfileId,  setActiveProfileId] = useState<string>("");
  const [editingProfile,   setEditingProfile]  = useState<Partial<RuntimeProfile> | null>(null);

  // ── Workspace / permission ────────────────────────────────────────────────
  const [permMode,         setPermMode]        = useState<"trusted"|"workspace"|"ask">("workspace");
  const [workspaceRoots,   setWorkspaceRoots]  = useState<string[]>([]);
  const [newRoot,          setNewRoot]         = useState("");

  // ── App ───────────────────────────────────────────────────────────────────
  const [autoStart,        setAutoStart]       = useState(false);
  const [settingsError,    setSettingsError]   = useState("");
  const [updaterStatus,    setUpdaterStatus]   = useState<string>("—");
  const [updateState,      setUpdateState]      = useState<"checking"|"available"|"downloading"|"ready"|"current"|"error">("checking");
  const [appVersion,       setAppVersion]       = useState<string>("—");
  const [cadBridge,        setCadBridge]        = useState<{ configured: boolean; envPath: string; url: string; importedAt: string | null } | null>(null);
  const [cadBridgeMessage, setCadBridgeMessage] = useState<string>("");
  const [extensionIds,     setExtensionIds]    = useState<string[]>([]);
  const [newExtId,         setNewExtId]        = useState("");
  const [extIdError,       setExtIdError]      = useState("");
  const [harnessStatus,    setHarnessStatus]   = useState<{ state: string; error?: string; baseUrl?: string | null }>({ state: "disabled" });
  const [harnessBusy,      setHarnessBusy]     = useState(false);

  // ── Keyboard shortcuts ──────────────────────────────────────────────────────
  const [shortcuts,        setShortcuts]        = useState<ShortcutConfig | null>(null);

  const load = useCallback(async () => {
    if (!bridge) return;
    try {
      const [all, active] = await Promise.all([
        bridge.config.getAll(),
        bridge.config.getActive(),
      ]);
      setProfiles(all);
      setActiveProfileId(active.id);

      const policy = await bridge.workspace.getPolicy();
      setPermMode(policy.mode as "trusted"|"workspace"|"ask");
      setWorkspaceRoots(policy.roots);

      const as = await bridge.autoStart.get();
      setAutoStart(as);

      const ids = await bridge.browser.getExtensionIds();
      setExtensionIds(ids);

      setShortcuts(await bridge.shortcuts.get());
      const [update, version] = await Promise.all([bridge.updater.getStatus(), bridge.version()]);
      setUpdaterStatus(formatUpdaterStatus(update));
      setUpdateState(update.state);
      setAppVersion(version);
      setCadBridge(await bridge.cadPrint.getBridgeConfig());
      setHarnessStatus(await bridge.harness.status());
    } catch (err) {
      setSettingsError(`Could not load all settings, so some values shown are defaults and may not reflect what is enforced: ${errorText(err)}`);
    }
  }, [bridge]);

  const updateShortcut = async (key: keyof ShortcutConfig, value: string) => {
    if (!bridge) return;
    setShortcuts(await bridge.shortcuts.set({ [key]: value }));
  };

  useEffect(() => {
    load();
    const off = bridge?.updater.onStatus((s) => { setUpdaterStatus(formatUpdaterStatus(s)); setUpdateState(s.state); });
    const offHarness = bridge?.harness.onStatus((status) => setHarnessStatus(status));
    return () => { off?.(); offHarness?.(); };
  }, [load]);

  // ── Profile actions ───────────────────────────────────────────────────────
  const handleActivate = async (id: string) => {
    const previous = activeProfileId;
    setActiveProfileId(id);
    try {
      await bridge?.config.setActive(id);
      setSettingsError("");
    } catch (err) {
      setActiveProfileId(previous);
      setSettingsError(`Could not switch the active profile: ${errorText(err)}`);
    }
  };

  const handleSaveProfile = async (p: Partial<RuntimeProfile>) => {
    if (!bridge) return;
    const saved = await bridge.config.save(p as any);
    setEditingProfile(null);
    const all = await bridge.config.getAll();
    setProfiles(all);
    if (!activeProfileId) setActiveProfileId(saved.id);
  };

  const handleDeleteProfile = async (id: string) => {
    const target = profiles.find((x) => x.id === id);
    const wasActive = activeProfileId === id;
    const fallback = profiles.find((x) => x.id !== id);
    const label = target?.name ?? id;
    const message = wasActive
      ? `Remove “${label}”? It is the ACTIVE profile and its stored API key is deleted too. Memex will switch to ${fallback ? `“${fallback.name}”` : "no profile"}, so new requests go there instead. This cannot be undone.`
      : `Remove “${label}”? Its stored API key is deleted too. This cannot be undone.`;
    if (!window.confirm(message)) return;
    await bridge?.config.delete(id);
    const all = await bridge?.config.getAll() ?? [];
    setProfiles(all);
    if (activeProfileId === id) setActiveProfileId(all[0]?.id ?? "");
  };

  // ── Permission mode ───────────────────────────────────────────────────────
  const handlePermMode = async (mode: "trusted"|"workspace"|"ask") => {
    const previous = permMode;
    setPermMode(mode);
    try {
      await bridge?.workspace.setPolicy({ mode });
      setSettingsError("");
    } catch (err) {
      setPermMode(previous);
      setSettingsError(`Permission mode was not changed (still "${previous}"): ${errorText(err)}`);
    }
  };

  // ── Workspace roots ───────────────────────────────────────────────────────
  const handleAddRoot = async () => {
    if (!newRoot.trim() || !bridge) return;
    try {
      await bridge.workspace.addRoot(newRoot.trim());
      const policy = await bridge.workspace.getPolicy();
      setWorkspaceRoots(policy.roots);
      setNewRoot("");
      setSettingsError("");
    } catch (err) {
      setSettingsError(`Could not add the workspace root: ${errorText(err)}`);
    }
  };

  const handlePickRoot = async () => {
    const folder = await bridge?.dialog.openFolder();
    if (!folder) return;
    await bridge?.workspace.addRoot(folder);
    const policy = await bridge?.workspace.getPolicy();
    setWorkspaceRoots(policy?.roots ?? []);
  };

  // ── Extension IDs ─────────────────────────────────────────────────────────
  const isValidExtId = (id: string) => /^[a-z]{32}$/.test(id.trim());

  const handleAddExtId = async () => {
    const id = newExtId.trim();
    if (!isValidExtId(id)) { setExtIdError("Must be 32 lowercase letters (Chrome extension ID)"); return; }
    if (extensionIds.includes(id)) { setExtIdError("Already in list"); return; }
    const next = [...extensionIds, id];
    await bridge?.browser.setExtensionIds(next);
    setExtensionIds(next);
    setNewExtId("");
    setExtIdError("");
  };

  const handleRemoveExtId = async (id: string) => {
    const next = extensionIds.filter((x) => x !== id);
    await bridge?.browser.setExtensionIds(next);
    setExtensionIds(next);
  };

  const handleCheckUpdates = async () => {
    if (!bridge) return;
    const status = await bridge.updater.check();
    setUpdaterStatus(formatUpdaterStatus(status));
    setUpdateState(status.state);
  };

  const handleImportCadBridge = async () => {
    if (!bridge) return;
    const result = await bridge.cadPrint.importBridgeConfig();
    if (result.canceled) return;
    if (!result.ok) {
      setCadBridgeMessage(result.error ?? "Could not import the CAD bridge configuration.");
      return;
    }
    setCadBridgeMessage("Local bridge configuration imported.");
    setCadBridge(await bridge.cadPrint.getBridgeConfig());
  };

  const setManagedHarness = async (enabled: boolean) => {
    if (!bridge) return;
    setHarnessBusy(true);
    try { setHarnessStatus(await bridge.harness.setManaged(enabled)); }
    finally { setHarnessBusy(false); }
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const sectionVisible = useCallback((title: string) => {
    if (isSearching) {
      const cat = SETTINGS_CATEGORIES.find((c) => c.id === categoryForSectionTitle(title));
      const haystack = `${title} ${cat?.label ?? ""} ${cat?.subtitle ?? ""} ${SECTION_KEYWORDS[title] ?? ""}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    }
    if (selectedCategory === "all") return true;
    return categoryForSectionTitle(title) === selectedCategory;
  }, [isSearching, normalizedQuery, selectedCategory]);

  const matchingCount = useMemo(() => {
    if (!isSearching) return 0;
    const allTitles = SETTINGS_CATEGORIES.flatMap((c) => c.sections);
    return allTitles.filter((title) => sectionVisible(title)).length;
  }, [isSearching, sectionVisible]);

  const badgeFor = (title: string) => {
    if (!isSearching && selectedCategory !== "all") return undefined;
    return SETTINGS_CATEGORIES.find((c) => c.id === categoryForSectionTitle(title))?.label;
  };

  const handleJumpToSection = (title: string) => {
    setSearchQuery("");
    setSelectedCategory(categoryForSectionTitle(title));
    window.setTimeout(() => {
      document.getElementById(settingsSectionId(title))?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 30);
  };

  if (!bridge) return <WebSettings />;

  const activeProfile = profiles.find((p) => p.id === activeProfileId);
  const currentCategoryMeta = SETTINGS_CATEGORIES.find((c) => c.id === selectedCategory);

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-canvas">
      {/* Top header with quick status summary */}
      <header className="border-b border-border/60 bg-surface/60 px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-text">Settings</h1>
          <p className="text-xs text-muted">Configure appearance, models, runtime routing, workspace permissions, and integrations</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => { setSearchQuery(""); setSelectedCategory("runtime"); }}
            className="flex items-center gap-1.5 rounded-full border border-border/60 bg-surface2/60 px-2.5 py-1 text-muted hover:border-accent/40 hover:text-text transition-colors"
            title="Active routing profile"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
            <span>Profile: <strong className="font-medium text-text">{activeProfile?.name ?? "Default"}</strong></span>
          </button>
          <button
            type="button"
            onClick={() => { setSearchQuery(""); setSelectedCategory("runtime"); }}
            className="flex items-center gap-1.5 rounded-full border border-border/60 bg-surface2/60 px-2.5 py-1 text-muted hover:border-accent/40 hover:text-text transition-colors"
            title="Built-in local runtime status"
          >
            <span className={`h-1.5 w-1.5 rounded-full ${harnessStatus.state === "ready" ? "bg-green" : "bg-muted"}`} />
            <span>Local Runtime: <strong className="font-medium text-text">{harnessStatus.state === "ready" ? "Running" : "Off"}</strong></span>
          </button>
          <button
            type="button"
            onClick={() => { setSearchQuery(""); setSelectedCategory("workspace"); }}
            className="flex items-center gap-1.5 rounded-full border border-border/60 bg-surface2/60 px-2.5 py-1 text-muted hover:border-accent/40 hover:text-text transition-colors"
            title="Workspace permission mode"
          >
            <span>Permissions: <strong className="font-medium capitalize text-text">{permMode}</strong></span>
          </button>
          <button
            type="button"
            onClick={() => { setSearchQuery(""); setSelectedCategory("general"); }}
            className="rounded-full border border-border/60 bg-surface2/60 px-2.5 py-1 font-mono text-[11px] text-muted hover:border-accent/40 hover:text-text transition-colors"
            title="Application version"
          >
            v{appVersion}
          </button>
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        {/* Left category sidebar */}
        <aside
          aria-label="Settings categories"
          className="w-full md:w-64 lg:w-72 shrink-0 border-b md:border-b-0 md:border-r border-border/60 bg-surface/30 p-3 md:p-4 flex flex-col gap-3 md:overflow-y-auto"
        >
          <div className="relative">
            <input
              type="search"
              aria-label="Search settings"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search settings (e.g. Ollama, keys, scale)…"
              className="w-full rounded-lg border border-border/60 bg-surface2 px-3 py-1.5 text-xs text-text placeholder:text-faint focus:outline-none focus:ring-1 focus:ring-accent/60"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear settings search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted hover:text-text"
              >
                ✕
              </button>
            )}
          </div>

          <nav role="tablist" aria-label="Settings category tabs" className="flex md:flex-col gap-1 overflow-x-auto md:overflow-visible pb-1 md:pb-0">
            {SETTINGS_CATEGORIES.map((cat) => {
              const active = !isSearching && selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setSearchQuery("");
                    setSelectedCategory(cat.id);
                  }}
                  className={`flex flex-col items-start text-left rounded-lg px-3 py-2 transition-colors shrink-0 md:shrink ${
                    active
                      ? "bg-accent/12 border border-accent/40 text-text"
                      : "border border-transparent text-muted hover:bg-surface2/60 hover:text-text"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className={`text-xs font-medium ${active ? "text-accent" : "text-text/90"}`}>{cat.label}</span>
                    <span className="rounded-full bg-surface2 px-1.5 py-0.5 text-[10px] text-faint">
                      {cat.sections.length}
                    </span>
                  </div>
                  <span className="hidden md:block text-[11px] text-faint mt-0.5 line-clamp-1">{cat.subtitle}</span>
                </button>
              );
            })}

            <div className="hidden md:block my-1 border-t border-border/40" />

            <button
              type="button"
              role="tab"
              aria-selected={!isSearching && selectedCategory === "all"}
              onClick={() => {
                setSearchQuery("");
                setSelectedCategory("all");
              }}
              className={`flex items-center justify-between text-left rounded-lg px-3 py-2 text-xs transition-colors shrink-0 md:shrink ${
                !isSearching && selectedCategory === "all"
                  ? "bg-accent/12 border border-accent/40 text-accent font-medium"
                  : "border border-transparent text-muted hover:bg-surface2/60 hover:text-text"
              }`}
            >
              <span>All Settings</span>
              <span className="rounded-full bg-surface2 px-1.5 py-0.5 text-[10px] text-faint">
                {SETTINGS_CATEGORIES.reduce((sum, c) => sum + c.sections.length, 0)}
              </span>
            </button>
          </nav>
        </aside>

        {/* Main settings content pane */}
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 space-y-5">
            <SettingsSectionNavigation onSelectSection={handleJumpToSection} />

            {isSearching ? (
              <div className="flex items-center justify-between rounded-lg border border-border/50 bg-surface/60 px-3.5 py-2 text-xs text-muted">
                <span>
                  Showing <strong className="text-text">{matchingCount}</strong> matching section{matchingCount === 1 ? "" : "s"} for{" "}
                  <strong className="text-text">"{searchQuery.trim()}"</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="text-accent hover:underline"
                >
                  Clear filter
                </button>
              </div>
            ) : currentCategoryMeta ? (
              <div className="border-b border-border/50 pb-3">
                <h2 className="text-sm font-semibold text-text">{currentCategoryMeta.label}</h2>
                <p className="text-xs text-muted mt-0.5">{currentCategoryMeta.subtitle}</p>
              </div>
            ) : (
              <div className="border-b border-border/50 pb-3">
                <h2 className="text-sm font-semibold text-text">All Settings</h2>
                <p className="text-xs text-muted mt-0.5">Complete list of all desktop, model, runtime, workspace, and integration settings</p>
              </div>
            )}

            {isSearching && matchingCount === 0 && (
              <div className="rounded-xl border border-border/60 bg-surface/40 p-8 text-center space-y-2">
                <p className="text-sm font-medium text-text">No settings match "{searchQuery.trim()}"</p>
                <p className="text-xs text-muted">Try searching for a provider name, "Ollama", "scale", "permissions", "shortcuts", or "MCP".</p>
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="mt-2 inline-flex rounded-lg border border-border/60 bg-surface2 px-3 py-1.5 text-xs text-text hover:bg-surface2/80"
                >
                  Show all settings in {currentCategoryMeta?.label ?? "current category"}
                </button>
              </div>
            )}

            {settingsError && (
              <div role="alert" data-testid="settings-error" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                {settingsError}
              </div>
            )}

            {/* ── Account & Access ── */}
            {sectionVisible("Identity") && <IdentitySection categoryBadge={badgeFor("Identity")} />}
            {sectionVisible("User permissions (administrator)") && <AdminSection categoryBadge={badgeFor("User permissions (administrator)")} />}

            {/* ── General & Appearance ── */}
            {sectionVisible("Appearance & layout") && <AppearanceLayoutSection categoryBadge={badgeFor("Appearance & layout")} />}
            {sectionVisible("Memex Code") && <CodeModeSection categoryBadge={badgeFor("Memex Code")} />}
            {sectionVisible("App") && (
              <Section title="App" categoryBadge={badgeFor("App")}>
                <Row label="Version">
                  <span className="text-sm font-mono text-text/80">{appVersion}</span>
                </Row>
                <Row label="Launch at login">
                  <Toggle checked={autoStart} onChange={async (v) => {
                    const previous = autoStart;
                    setAutoStart(v);
                    try {
                      await bridge.autoStart.set(v);
                      setSettingsError("");
                    } catch (err) {
                      setAutoStart(previous);
                      setSettingsError(`Launch at login was not changed: ${errorText(err)}`);
                    }
                  }} />
                </Row>
                <Row label="Updates">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-muted">{updaterStatus}</span>
                    <button
                      onClick={handleCheckUpdates}
                      disabled={updateState === "checking" || updateState === "downloading"}
                      className="px-2.5 py-1 text-xs rounded-md border border-border/60 bg-surface2 hover:bg-surface2/80 disabled:opacity-50"
                    >{updateState === "checking" ? "Checking…" : "Check now"}</button>
                    {updateState === "ready" && (
                      <button
                        onClick={() => bridge.updater.install()}
                        className="px-2.5 py-1 text-xs rounded-md border border-accent/40 bg-accent/15 text-accent hover:bg-accent/25"
                      >Restart & install</button>
                    )}
                  </div>
                </Row>
                <Row label="Friday CAD bridge">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-sm ${cadBridge?.configured ? "text-green" : "text-muted"}`}>
                        {cadBridge?.configured ? `Configured · ${cadBridge.url}` : "Not imported"}
                      </span>
                      <button
                        onClick={handleImportCadBridge}
                        className="px-2.5 py-1 text-xs rounded-md border border-border/60 bg-surface2 hover:bg-surface2/80"
                      >{cadBridge?.configured ? "Re-import…" : "Import…"}</button>
                    </div>
                    <p className="text-[11px] text-muted">
                      Stores the selected bridge configuration path in Memex. The token remains in that local <code>.env</code> file and is never copied into the app UI.
                    </p>
                    {cadBridgeMessage && <p className="text-[11px] text-muted">{cadBridgeMessage}</p>}
                  </div>
                </Row>
              </Section>
            )}
            {shortcuts && sectionVisible("Keyboard Shortcuts") && (
              <Section title="Keyboard Shortcuts" categoryBadge={badgeFor("Keyboard Shortcuts")}>
                <Row label="Quick entry">
                  <ShortcutCapture value={shortcuts.toggleQuick} onChange={(v) => updateShortcut("toggleQuick", v)} />
                </Row>
                <Row label="Show window">
                  <ShortcutCapture value={shortcuts.showWindow} onChange={(v) => updateShortcut("showWindow", v)} />
                </Row>
                <Row label="New conversation">
                  <ShortcutCapture value={shortcuts.newChat} onChange={(v) => updateShortcut("newChat", v)} />
                </Row>
                <p className="text-[11px] text-muted pt-1">
                  Global shortcuts work system-wide. Click a binding and press the new key combination.
                </p>
              </Section>
            )}

            {/* ── Runtime & Routing ── */}
            {sectionVisible("Routing") && (
              <Section title="Routing" categoryBadge={badgeFor("Routing")}>
                <div className="space-y-2">
                  {profiles.map((p) => (
                    <div key={p.id}
                      className={`flex items-center gap-3 px-3 py-2 rounded-lg border transition-colors
                        ${activeProfileId === p.id
                          ? "border-accent/50 bg-accent/10"
                          : "border-border/40 bg-surface2/40 hover:bg-surface2/70"}`}
                    >
                      <button
                        onClick={() => handleActivate(p.id)}
                        className="flex-1 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-text">{p.name}</span>
                          <span className={`text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full border
                            ${p.providerType === "external"
                              ? "border-yellow/30 text-yellow"
                              : "border-border/50 text-muted"}`}
                          >{p.providerType === "external" ? "External" : "Internal"}</span>
                        </div>
                        <div className="text-xs text-muted truncate">{p.agentRuntime}</div>
                      </button>
                      {activeProfileId === p.id && (
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-accent px-2 py-0.5 rounded-full border border-accent/30">
                          Active
                        </span>
                      )}
                      {!p.readonly && (
                        <>
                          <button
                            onClick={() => setEditingProfile(p)}
                            className="text-xs text-muted hover:text-text px-2 py-1"
                          >Edit</button>
                          <button
                            onClick={() => handleDeleteProfile(p.id)}
                            className="text-xs text-red-400 hover:text-red-300 px-2 py-1"
                          >Remove</button>
                        </>
                      )}
                    </div>
                  ))}
                </div>

                {editingProfile ? (
                  <ProfileEditor
                    profile={editingProfile}
                    onSave={handleSaveProfile}
                    onCancel={() => setEditingProfile(null)}
                  />
                ) : (
                  <button
                    onClick={() => setEditingProfile({})}
                    className="text-sm text-accent hover:text-accent/80"
                  >+ Add profile</button>
                )}
              </Section>
            )}
            {sectionVisible("Built-in Memex runtime") && (
              <Section title="Built-in Memex runtime" categoryBadge={badgeFor("Built-in Memex runtime")}>
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="text-sm text-text/90">Start Memex's own agent runtime on this PC</div>
                      <p className="mt-0.5 text-xs text-muted">The runtime is the service that takes your chats and tool requests and sends them to models. Turning this on launches one bundled with the app, reachable only from this computer. Turning it off goes back to whichever profile you have selected — your saved profiles are never edited.</p>
                    </div>
                    <Toggle label="Start Memex's own agent runtime on this PC" checked={harnessStatus.state !== "disabled"} onChange={(enabled) => void setManagedHarness(enabled)} />
                  </div>
                  {harnessBusy && <p role="status" className="text-xs text-muted">Starting or stopping the local runtime…</p>}
                  {harnessStatus.state === "ready" && <p role="status" className="text-xs text-accent">Running locally at {harnessStatus.baseUrl}.</p>}
                  {harnessStatus.state === "disabled" && <p className="text-xs text-muted">Off. The app is using your selected profile's runtime, if it has one.</p>}
                  {harnessStatus.state === "unavailable" && <p role="status" className="text-xs text-yellow">{harnessStatus.error}</p>}
                  {harnessStatus.state !== "disabled" && harnessStatus.state !== "ready" && harnessStatus.state !== "unavailable" && <p role="status" className="text-xs text-muted">Runtime state: {harnessStatus.state}.</p>}
                </div>
              </Section>
            )}
            {sectionVisible("PocketPal phone access") && (
              <Section title="PocketPal phone access" categoryBadge={badgeFor("PocketPal phone access")}>
                <PocketPalBridge />
              </Section>
            )}
            {sectionVisible("GPU lanes") && <GpuLanesSection />}

            {/* ── Models & Providers ── */}
            {sectionVisible("Model providers") && (
              <Section title="Model providers" categoryBadge={badgeFor("Model providers")}>
                <ModelProviders />
              </Section>
            )}
            {sectionVisible("Local LLMs") && (
              <Section title="Local LLMs" categoryBadge={badgeFor("Local LLMs")}>
                <p className="text-xs text-muted">
                  Discover Ollama, Open WebUI, ComfyUI, and a local Memex harness on this computer. The guided setup recommends models from your hardware and only changes routing when you approve it.
                </p>
                <button
                  onClick={async () => {
                    if (!confirmReloadWithUnsavedEdits()) return;
                    await bridge.config.requireWizard();
                    window.location.reload();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80"
                >Set up Local LLMs…</button>
              </Section>
            )}
            {sectionVisible("Model hosts") && (
              <Section title="Model hosts" categoryBadge={badgeFor("Model hosts")}>
                <RuntimeNodes />
              </Section>
            )}
            {sectionVisible("Add or import a model") && (
              <Section title="Add or import a model" categoryBadge={badgeFor("Add or import a model")}>
                <p className="text-xs text-muted">
                  Download a model by name, or import a GGUF or Modelfile from disk, onto one of your Ollama engines.
                </p>
                <AddModel />
              </Section>
            )}
            {sectionVisible("Embeddings") && (
              <Section title="Embeddings" categoryBadge={badgeFor("Embeddings")}>
                <EmbedderChoice />
              </Section>
            )}

            {/* ── Workspace & Safety ── */}
            {sectionVisible("Permission Mode") && (
              <Section title="Permission Mode" categoryBadge={badgeFor("Permission Mode")}>
                <Row label="Mode">
                  <div className="flex gap-2">
                    {(["trusted", "workspace", "ask"] as const).map((m) => (
                      <button
                        key={m}
                        onClick={() => handlePermMode(m)}
                        className={`px-3 py-1 rounded-lg text-sm border capitalize transition-colors
                          ${permMode === m
                            ? "border-accent/50 bg-accent/10 text-accent"
                            : "border-border/40 bg-surface2/40 text-muted hover:text-text"}`}
                      >{m}</button>
                    ))}
                  </div>
                </Row>
                <p className="text-xs text-muted">
                  {permMode === "trusted"   && "All file, shell, and PTY operations allowed without prompting."}
                  {permMode === "workspace" && "Operations inside workspace roots allowed; anything outside prompts."}
                  {permMode === "ask"       && "Every file, shell, and terminal operation requires approval."}
                </p>
              </Section>
            )}
            {sectionVisible("Workspace Roots") && (
              <Section title="Workspace Roots" categoryBadge={badgeFor("Workspace Roots")}>
                {workspaceRoots.length === 0 ? (
                  <p className="text-xs text-muted">No roots set — all paths are treated as inside workspace.</p>
                ) : (
                  <div className="space-y-1">
                    {workspaceRoots.map((r) => (
                      <div key={r} className="flex items-center gap-2 text-sm">
                        <span className="flex-1 font-mono text-xs text-muted truncate">{r}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <Input
                    value={newRoot}
                    onChange={setNewRoot}
                    placeholder="/path/to/workspace"
                    label="Workspace root path"
                    className="flex-1"
                  />
                  <button
                    onClick={handleAddRoot}
                    className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80"
                  >Add</button>
                  <button
                    onClick={handlePickRoot}
                    className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80"
                  >Browse</button>
                </div>
              </Section>
            )}
            {sectionVisible("Hooks") && (
              <Section title="Hooks" categoryBadge={badgeFor("Hooks")}>
                <Hooks />
              </Section>
            )}

            {/* ── Tools & Integrations ── */}
            {sectionVisible("Skill Registry") && (
              <Section title="Skill Registry" categoryBadge={badgeFor("Skill Registry")}>
                <SkillRegistry />
              </Section>
            )}
            {sectionVisible("MCP Bridge") && (
              <Section title="MCP Bridge" categoryBadge={badgeFor("MCP Bridge")}>
                <McpBridge />
              </Section>
            )}
            {sectionVisible("Homelab MCP servers") && (
              <Section title="Homelab MCP servers" categoryBadge={badgeFor("Homelab MCP servers")}>
                <ExternalMcpServers />
              </Section>
            )}
            {sectionVisible("GitHub — Pull Requests") && (
              <Section title="GitHub — Pull Requests" categoryBadge={badgeFor("GitHub — Pull Requests")}>
                <GitHubPushConnect />
              </Section>
            )}
            {sectionVisible("Development Tool Setup") && (
              <Section title="Development Tool Setup" categoryBadge={badgeFor("Development Tool Setup")}>
                <UnrealEngineSetup />
              </Section>
            )}
            {sectionVisible("decomp.wtf agents") && (
              <Section title="decomp.wtf agents" categoryBadge={badgeFor("decomp.wtf agents")}>
                <DecompConnect />
              </Section>
            )}
            {sectionVisible("Browser Extension") && (
              <Section title="Browser Extension" categoryBadge={badgeFor("Browser Extension")}>
                <p className="text-xs text-muted">
                  Chrome extension IDs allowed to connect via the native messaging bridge.
                  Each ID is 32 lowercase letters (shown in chrome://extensions when developer mode is on).
                </p>
                {extensionIds.length > 0 && (
                  <div className="space-y-1">
                    {extensionIds.map((id) => (
                      <div key={id} className="flex items-center gap-2">
                        <span className="flex-1 font-mono text-xs text-muted">{id}</span>
                        <button
                          onClick={() => handleRemoveExtId(id)}
                          className="text-xs text-red-400 hover:text-red-300"
                        >Remove</button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <Input
                    value={newExtId}
                    onChange={(v) => { setNewExtId(v); setExtIdError(""); }}
                    placeholder="abcdefghijklmnopqrstuvwxyzabcdef"
                    label="Extension ID"
                    error={extIdError}
                  />
                  <button
                    onClick={handleAddExtId}
                    className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80 self-start"
                  >Add</button>
                </div>
              </Section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function formatUpdaterStatus(s: { state: string; version?: string; percent?: number; message?: string }): string {
  return s.state === "available"   ? `Update available: ${s.version ?? "new version"}` :
         s.state === "downloading" ? `Downloading… ${s.percent ?? 0}%` :
         s.state === "ready"       ? `Ready to install: ${s.version ?? "new version"}` :
         s.state === "error"       ? `Update check failed: ${s.message ?? "unknown error"}` :
         s.state === "current"     ? "Up to date" : "Checking for updates…";
}
