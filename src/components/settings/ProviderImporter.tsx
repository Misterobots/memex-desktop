import { useCallback, useEffect, useRef, useState } from "react";
import { desktop, type VaultEntry, type VaultModel } from "../../lib/desktop";
import { METER_STYLES, formatRates, formatUsage, useMeterStyle, useProviderMeter, usedFraction, remainingUsd, writeMeterStyle } from "../../lib/provider-meter";
import { UsageMeter } from "../shared/UsageMeter";

type Source = { id: string; label: string; note: string | null; kind: "api" | "tool"; needsEndpoint: boolean };

/**
 * Add a provider, import its live model list, choose the models to keep.
 *
 * Everything here talks to main's vault, never to the active profile's runtime, so it
 * works with the runtime down or stale. The key is write-only: it goes to main once,
 * is stored encrypted, and nothing on this side can read it back.
 */
export function ProviderImporter() {
  const vault = desktop()?.vault;
  const [sources, setSources] = useState<Source[]>([]);
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [sourceId, setSourceId] = useState("openrouter");
  const [apiKey, setApiKey] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const meter = useProviderMeter();
  const meterStyle = useMeterStyle();

  const reload = useCallback(async () => {
    if (vault) setEntries(await vault.list());
  }, [vault]);

  useEffect(() => {
    void vault?.sources().then(setSources);
    void reload();
  }, [vault, reload]);

  if (!vault) return null;

  const source = sources.find((s) => s.id === sourceId);
  const isTool = source?.kind === "tool";

  // Push to the active runtime shortly after any change, so the vault and the runtime
  // never disagree until someone remembers to press Done. Failure leaves the vault intact.
  const syncTimer = useRef<number | undefined>(undefined);
  const scheduleSync = useCallback(() => {
    window.clearTimeout(syncTimer.current);
    syncTimer.current = window.setTimeout(async () => {
      try {
        const rows = await vault?.sync();
        const failed = (rows ?? []).filter((r) => !r.ok);
        if (failed.length > 0) setMessage({ ok: false, text: `Runtime sync skipped for ${failed.map((f) => f.id).join(", ")}: ${failed[0].detail}` });
      } finally {
        window.dispatchEvent(new Event("memex:providers-synced"));
      }
    }, 700);
  }, [vault]);
  useEffect(() => () => window.clearTimeout(syncTimer.current), []);

  const syncQuietly = async () => {
    const rows = await vault.sync();
    const failed = rows.filter((r) => !r.ok);
    return failed.length === 0 ? "" : ` Runtime sync skipped for ${failed.map((f) => f.id).join(", ")} (${failed[0].detail})`;
  };

  const doImport = async () => {
    setBusy(true);
    setMessage(null);
    const result = isTool
      ? await vault.detect(sourceId)
      : await vault.import(sourceId, apiKey, source?.needsEndpoint ? endpoint : undefined);
    setBusy(false);
    if (!result.ok) return setMessage({ ok: false, text: result.detail });
    setApiKey("");
    await reload();
    setOpen(sourceId);
    scheduleSync();
    setMessage({ ok: true, text: isTool
      ? `${result.detail} Detected only: local CLI routing is not available in chat yet.`
      : `${result.detail} Tick the ones you want to use.` });
  };

  const toggle = async (entry: VaultEntry, model: VaultModel) => {
    const next = entry.selected.includes(model.id)
      ? entry.selected.filter((id) => id !== model.id)
      : [...entry.selected, model.id];
    await vault.select(entry.id, next);
    await reload();
    scheduleSync();
  };

  const finish = async () => {
    setBusy(true);
    const note = await syncQuietly();
    setBusy(false);
    setMessage({ ok: true, text: `Saved.${note}` });
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">
        Keys are stored in this app, encrypted by your OS, and work with any profile. API models run on the
        provider&rsquo;s hardware, not your GPU. Local CLI tools are detected separately and are not chat routes yet.
      </p>

      <div className="px-3 py-2 rounded-lg border border-border/40 bg-surface2/40 space-y-2">
        <div className="flex flex-wrap gap-2">
          <select
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
            className="bg-surface2 border border-border/40 rounded px-2 py-1 text-xs text-text"
          >
            {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          {source?.needsEndpoint && (
            <input
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://host/v1"
              className="flex-1 min-w-[12rem] bg-surface2 border border-border/40 rounded px-2 py-1 text-xs text-text"
            />
          )}
          {!isTool && <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="API key"
            className="flex-1 min-w-[12rem] bg-surface2 border border-border/40 rounded px-2 py-1 text-xs text-text"
          />}
          <button
            disabled={busy || (!isTool && !apiKey.trim())}
            onClick={doImport}
            className="px-3 py-1 rounded bg-accent/20 text-accent text-xs disabled:opacity-40"
          >
            {busy ? (isTool ? "Detecting…" : "Importing…") : isTool ? "Detect" : "Import models"}
          </button>
        </div>
        {source?.note && <p className="text-[11px] text-muted">{source.note}</p>}
        <p className="text-[11px] text-muted">
          APIs take a key. Claude Code and Codex are tools: they are detected here and keep their own sign-in.
        </p>
        <div className="flex items-center gap-2 text-[11px] text-muted">
          <span>Usage meter</span>
          {METER_STYLES.map((m) => (
            <button
              key={m.id}
              onClick={() => writeMeterStyle(m.id)}
              className={`flex items-center gap-1 px-2 py-0.5 rounded border ${meterStyle === m.id ? "border-accent/60 text-text" : "border-border/40"}`}
            >
              <UsageMeter fraction={0.37} style={m.id} size={12} />
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {message && (
        <p className={`text-xs ${message.ok ? "text-muted" : "text-yellow"}`}>{message.text}</p>
      )}

      <ul className="space-y-1">
        {entries.map((entry) => {
          const isOpen = open === entry.id;
          const q = filter.trim().toLowerCase();
          const shown = entry.models.filter((m) => !q || m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)).slice(0, 200);
          return (
            <li key={entry.id} className="px-3 py-2 rounded-lg border border-border/40 bg-surface2/40">
              <div className="flex items-center gap-2">
                <span
                  className="flex items-center"
                  title={`${meter.usage[entry.id]?.detail ?? "Usage"}: ${formatUsage(meter.usage[entry.id])}`}
                >
                  <UsageMeter fraction={usedFraction(meter.usage[entry.id])} remainingUsd={remainingUsd(meter.usage[entry.id])} style={meterStyle} />
                </span>
                <span className="text-sm font-medium text-text">{entry.label}</span>
                <span className="text-xs text-muted">
                  {entry.kind === "tool"
                    ? "Detected locally · not available for chat routing"
                    : <>{entry.selected.length} of {entry.models.length} models offered · {entry.adapter.replace("_", " ")}</>}
                  {meter.usage[entry.id]?.supported && <> · {formatUsage(meter.usage[entry.id])}</>}
                  {entry.keyReadable === false && (
                    <span className="ml-2 text-yellow">· saved key unreadable — paste it again above; your selection is kept</span>
                  )}
                </span>
                <span className="ml-auto flex gap-2 text-xs">
                  <button className="text-accent" onClick={() => { setOpen(isOpen ? null : entry.id); setFilter(""); }}>
                    {isOpen ? "Close" : "Choose models"}
                  </button>
                  <button
                    className="text-muted"
                    onClick={async () => {
                      const r = await vault.refresh(entry.id);
                      setMessage({ ok: r.ok, text: r.detail });
                      await reload();
                      meter.refresh();
                    }}
                  >
                    Refresh
                  </button>
                  <button
                    className="text-muted"
                    onClick={async () => { await vault.remove(entry.id); await reload(); scheduleSync(); }}
                  >
                    Remove
                  </button>
                </span>
              </div>
              {isOpen && (
                <div className="mt-2 space-y-1">
                  <input
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder={`Search ${entry.models.length} models`}
                    className="w-full bg-surface2 border border-border/40 rounded px-2 py-1 text-xs text-text"
                  />
                  <div className="max-h-56 overflow-y-auto space-y-0.5">
                    {shown.map((m) => (
                      <label key={m.id} title={formatRates(m.pricing)} className="flex items-center gap-2 text-xs text-text cursor-pointer">
                        <input
                          type="checkbox"
                          checked={entry.selected.includes(m.id)}
                          disabled={entry.kind === "tool"}
                          title={entry.kind === "tool" ? "CLI model routing is not available in chat yet." : undefined}
                          onChange={() => toggle(entry, m)}
                        />
                        <span className="truncate">{m.label}</span>
                        {m.label !== m.id && <span className="text-muted truncate">{m.id}</span>}
                        {m.pricing && <span className="ml-auto pl-2 text-faint whitespace-nowrap">{formatRates(m.pricing).replace(" per 1M tokens", "/M")}</span>}
                      </label>
                    ))}
                  </div>
                  <button disabled={busy || entry.kind === "tool"} onClick={finish} className="px-3 py-1 rounded bg-accent/20 text-accent text-xs">
                    {entry.kind === "tool" ? "Detected" : "Done"}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
