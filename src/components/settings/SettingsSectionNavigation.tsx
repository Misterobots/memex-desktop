import { useState } from "react";

export function settingsSectionId(title: string) {
  return `settings-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

export const SETTINGS_SECTIONS = [
  "Identity", "Memex Code", "Appearance & layout", "Routing", "GPU lanes", "Local LLMs",
  "Built-in Memex runtime", "PocketPal phone access", "Embeddings", "Model hosts", "Add or import a model",
  "Model providers", "Development Tool Setup", "Permission Mode", "Workspace Roots",
  "Hooks", "App", "Browser Extension", "Keyboard Shortcuts", "Skill Registry",
  "MCP Bridge", "Homelab MCP servers", "decomp.wtf agents", "GitHub — Pull Requests",
];

export function SettingsSectionNavigation({ onSelectSection }: { onSelectSection?: (title: string) => void } = {}) {
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="sticky top-0 z-20 -mx-4 sm:-mx-6 border-y border-border/50 bg-canvas/95 px-4 py-2 backdrop-blur sm:px-6">
      <summary className="cursor-pointer select-none text-sm font-medium text-text">Jump to a setting</summary>
      <nav aria-label="Settings sections" className="mt-2 grid max-h-[45vh] grid-cols-2 gap-1 overflow-y-auto rounded-lg border border-border/50 bg-surface p-2 sm:grid-cols-3">
        {SETTINGS_SECTIONS.map((title) => (
          <a
            key={title}
            href={`#${settingsSectionId(title)}`}
            onClick={() => {
              onSelectSection?.(title);
              setOpen(false);
            }}
            className="rounded px-2 py-1.5 text-xs text-muted hover:bg-surface2 hover:text-text"
          >
            {title}
          </a>
        ))}
      </nav>
    </details>
  );
}
