import { useEffect, useState, useCallback } from "react";
import { requestSandbox } from "../shared/SandboxSetup";
import { desktop, type RuntimeProfile, type ShortcutConfig } from "../../lib/desktop";
import { useStore } from "../../lib/store";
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
import { UserPermissionsView } from "./UserPermissionsView";
import { IDENTITY_CHANGED_EVENT, getMyPermissions } from "../../lib/user-permissions";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section id={settingsSectionId(title)} className="scroll-mt-16 border border-border/60 rounded-xl overflow-hidden">
      <div className="px-4 py-2.5 bg-surface2/60 border-b border-border/40">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">{title}</h3>
      </div>
      <div className="p-4 space-y-3">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-sm text-text/80 pt-0.5 min-w-[140px]">{label}</span>
      <div className="flex-1">{children}</div>
    </div>
  );
}

function Input({ value, onChange, placeholder, error, className = "" }: {
  value: string; onChange: (v: string) => void;
  placeholder?: string; error?: string; className?: string;
}) {
  return (
    <div>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`w-full px-3 py-1.5 rounded-lg bg-surface2 border text-sm text-text
          focus:outline-none focus:ring-1 focus:ring-accent/60
          ${error ? "border-red-500/60" : "border-border/60"}
          ${className}`}
      />
      {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
    </div>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`w-10 h-5.5 rounded-full transition-colors flex-shrink-0 relative
        ${checked ? "bg-accent" : "bg-surface2 border border-border/60"}`}
    >
      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all
        ${checked ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

export function IdentitySection() {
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
    <Section title="Identity">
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
export function AdminSection() {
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
    <Section title="User permissions (administrator)">
      <UserPermissionsView />
    </Section>
  );
}

function CodeModeSection() {
  const { codeEnabled, setCodeEnabled, featureFlags } = useStore();
  const revoked = featureFlags?.code === false;
  return (
    <Section title="Memex Code">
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

function AppearanceLayoutSection() {
  const { uiScale, uiDensity, setUiScale, setUiDensity } = useStore();
  const [resetNotice, setResetNotice] = useState("");

  const resetLayout = () => {
    if (!window.confirm("Reset saved panel sizes and Agent Dock state for every workspace?")) return;
    const keys = Object.keys(window.localStorage);
    keys.filter((key) => key.startsWith("memex.layout.")).forEach((key) => window.localStorage.removeItem(key));
    setResetNotice("Saved panel sizes reset. Reloading…");
    window.setTimeout(() => window.location.reload(), 150);
  };

  return (
    <Section title="Appearance & layout">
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
      <p className="text-xs text-muted -mt-1">Scales the app chrome, including menus, controls, and stream text. Generated files and previews keep their own sizing.</p>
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
  const { connections, selectedModel } = useStore();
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
    await bridge?.config.setActive(id);
    setActiveProfileId(id);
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
    await bridge?.config.delete(id);
    const all = await bridge?.config.getAll() ?? [];
    setProfiles(all);
    if (activeProfileId === id) setActiveProfileId(all[0]?.id ?? "");
  };

  // ── Permission mode ───────────────────────────────────────────────────────
  const handlePermMode = async (mode: "trusted"|"workspace"|"ask") => {
    setPermMode(mode);
    await bridge?.workspace.setPolicy({ mode });
  };

  // ── Workspace roots ───────────────────────────────────────────────────────
  const handleAddRoot = async () => {
    if (!newRoot.trim() || !bridge) return;
    await bridge.workspace.addRoot(newRoot.trim());
    const policy = await bridge.workspace.getPolicy();
    setWorkspaceRoots(policy.roots);
    setNewRoot("");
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

  if (!bridge) return <WebSettings />;

  return (
    <div className="flex-1 overflow-y-auto">
    <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6 space-y-5">

      <SettingsSectionNavigation />

      <IdentitySection />
      <CodeModeSection />
      <AppearanceLayoutSection />

      {/* ── Routing ── */}
      <Section title="Routing">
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

      <GpuLanesSection />

      <Section title="Local LLMs">
        <p className="text-xs text-muted">
          Discover Ollama, Open WebUI, ComfyUI, and a local Memex harness on this computer. The guided setup recommends models from your hardware and only changes routing when you approve it.
        </p>
        <button
          onClick={async () => {
            await bridge.config.requireWizard();
            window.location.reload();
          }}
          className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80"
        >Set up Local LLMs…</button>
      </Section>

      <Section title="Built-in Memex runtime">
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-sm text-text/90">Start Memex's own agent runtime on this PC</div>
              <p className="mt-0.5 text-xs text-muted">The runtime is the service that takes your chats and tool requests and sends them to models. Turning this on launches one bundled with the app, reachable only from this computer. Turning it off goes back to whichever profile you have selected — your saved profiles are never edited.</p>
            </div>
            <Toggle checked={harnessStatus.state !== "disabled"} onChange={(enabled) => void setManagedHarness(enabled)} />
          </div>
          {harnessBusy && <p role="status" className="text-xs text-muted">Starting or stopping the local runtime…</p>}
          {harnessStatus.state === "ready" && <p role="status" className="text-xs text-accent">Running locally at {harnessStatus.baseUrl}.</p>}
          {harnessStatus.state === "disabled" && <p className="text-xs text-muted">Off. The app is using your selected profile's runtime, if it has one.</p>}
          {harnessStatus.state === "unavailable" && <p role="status" className="text-xs text-yellow">{harnessStatus.error}</p>}
          {harnessStatus.state !== "disabled" && harnessStatus.state !== "ready" && harnessStatus.state !== "unavailable" && <p role="status" className="text-xs text-muted">Runtime state: {harnessStatus.state}.</p>}
        </div>
      </Section>

      <Section title="Embeddings">
        <EmbedderChoice />
      </Section>

      <Section title="Model hosts">
        <RuntimeNodes />
      </Section>

      <Section title="Add or import a model">
        <p className="text-xs text-muted">
          Download a model by name, or import a GGUF or Modelfile from disk, onto one of your Ollama engines.
        </p>
        <AddModel />
      </Section>

      <Section title="Model providers">
        <ModelProviders />
      </Section>

      <Section title="Development Tool Setup">
        <UnrealEngineSetup />
      </Section>

      {/* ── Permission Mode ── */}
      <Section title="Permission Mode">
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

      {/* ── Workspace Roots ── */}
      <Section title="Workspace Roots">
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

      {/* ── Hooks ── */}
      <Section title="Hooks">
        <Hooks />
      </Section>

      {/* ── App ── */}
      <Section title="App">
        <Row label="Version">
          <span className="text-sm font-mono text-text/80">{appVersion}</span>
        </Row>
        <Row label="Launch at login">
          <Toggle checked={autoStart} onChange={async (v) => {
            setAutoStart(v);
            await bridge.autoStart.set(v);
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

      {/* ── Browser Extension IDs ── */}
      <Section title="Browser Extension">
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
            error={extIdError}
          />
          <button
            onClick={handleAddExtId}
            className="px-3 py-1.5 rounded-lg bg-surface2 border border-border/60 text-sm hover:bg-surface2/80 self-start"
          >Add</button>
        </div>
      </Section>

      {/* ── Keyboard Shortcuts ── */}
      {shortcuts && (
        <Section title="Keyboard Shortcuts">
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

      {/* ── Skill Registry ── */}
      <Section title="Skill Registry">
        <SkillRegistry />
      </Section>

      {/* ── GitHub — Pull Requests ── */}
      <Section title="MCP Bridge">
        <McpBridge />
      </Section>

      <AdminSection />

      <Section title="decomp.wtf agents">
        <DecompConnect />
      </Section>

      <Section title="GitHub — Pull Requests">
        <GitHubPushConnect />
      </Section>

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
