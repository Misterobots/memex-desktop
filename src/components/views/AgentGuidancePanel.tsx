/**
 * Guidance tab of an agent build (plan A4): role, the guidance contract, notes, skills attached to this
 * agent only, the model's routing slot, and the expert charter. Edits go through `onChange` like the
 * gear grid's, so they save the same way; the runtime then checks the AgentSpec and its issues show here.
 */
import { useEffect, useState } from "react";
import { SPEC_ROLES, type AgentBuild, type BuildSpec } from "../../lib/deck-format";
import { desktop } from "../../lib/desktop";

const field = "w-full rounded-md border border-border/60 bg-surface2 px-2.5 py-1.5 text-xs text-text placeholder:text-faint focus:outline-none focus:ring-1 focus:ring-accent/60";
const label = "mb-1 block text-[11px] font-medium text-muted";

type SourceKind = "path" | "kb" | "url";

const lines = (text: string) => text.split("\n").map(s => s.trim()).filter(Boolean);

export function AgentGuidancePanel({ build, onChange, issues = [] }: {
  build: AgentBuild;
  onChange: (build: AgentBuild) => void;
  /** The runtime's reasons for refusing the last save, in its words. */
  issues?: string[];
}) {
  const spec: BuildSpec = build.spec ?? {};
  const contract = spec.guidance?.contract ?? {};
  const [slots, setSlots] = useState<string[]>([]);
  const [skillDraft, setSkillDraft] = useState("");
  const [sourceDraft, setSourceDraft] = useState<{ kind: SourceKind; ref: string }>({ kind: "path", ref: "" });
  const [neverText, setNeverText] = useState((contract.never ?? []).join("\n"));

  useEffect(() => {
    const bridge = desktop();
    if (!bridge?.routing) return;
    let alive = true;
    void bridge.routing.get().then(rs => { if (alive) setSlots(Object.keys(rs.routing.routing ?? {}).sort()); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const update = (next: BuildSpec) => onChange({ ...build, spec: next, updatedAt: new Date().toISOString() });
  const setContract = (patch: Partial<typeof contract>) =>
    update({ ...spec, guidance: { ...spec.guidance, contract: { ...contract, ...patch } } });
  const skills = spec.skills ?? [];
  const addSkill = () => {
    const name = skillDraft.trim();
    if (name && !skills.includes(name)) update({ ...spec, skills: [...skills, name] });
    setSkillDraft("");
  };
  const role = spec.role || (SPEC_ROLES as readonly string[]).find(r => r === build.seat) || "coder";
  const isExpert = !!spec.expert;

  return (
    <div className="flex-1 overflow-y-auto p-4 lg:p-6">
      <div className="mx-auto w-full max-w-3xl space-y-5">
        {issues.length > 0 && (
          <div role="alert" className="rounded-lg border border-yellow/40 bg-yellow/5 p-3 text-xs text-yellow">
            The runtime didn't accept this agent's spec, so runs keep using the last version it accepted:
            <ul className="mt-1 list-disc pl-5 text-muted">{issues.map(i => <li key={i}>{i}</li>)}</ul>
          </div>
        )}

        <section aria-labelledby="g-role" className="grid gap-3 sm:grid-cols-2">
          <h2 id="g-role" className="sr-only">Role and model</h2>
          <div>
            <label className={label} htmlFor="g-role-select">Role</label>
            <select id="g-role-select" className={field} value={role} disabled={isExpert}
              onChange={e => update({ ...spec, role: e.target.value })}>
              {SPEC_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
            <p className="mt-1 text-[10px] text-faint">Starts from the built-in {role}'s instructions and tools.</p>
          </div>
          <div>
            <label className={label} htmlFor="g-slot">Model slot</label>
            <select id="g-slot" className={field} value={spec.routingSlot ?? ""}
              onChange={e => update({ ...spec, routingSlot: e.target.value || null })}>
              <option value="">{build.model ? `Pinned: ${build.model.model}` : "Routing default"}</option>
              {slots.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <p className="mt-1 text-[10px] text-faint">{build.model ? "The core model on the gear grid is pinned; a slot is the fallback." : "Pick a routing slot, or equip a core model on the gear grid."}</p>
          </div>
        </section>

        <section aria-labelledby="g-contract" className="space-y-3">
          <h2 id="g-contract" className="text-sm font-semibold text-text">Guidance contract</h2>
          <div>
            <label className={label} htmlFor="g-owns">Owns</label>
            <input id="g-owns" className={field} value={contract.owns ?? ""} placeholder="What this agent is responsible for"
              onChange={e => setContract({ owns: e.target.value })} />
          </div>
          <div>
            <label className={label} htmlFor="g-done">Done means</label>
            <input id="g-done" className={field} value={contract.done_means ?? ""} placeholder="How it knows the work is finished"
              onChange={e => setContract({ done_means: e.target.value })} />
          </div>
          <div>
            <label className={label} htmlFor="g-returns">Returns</label>
            <input id="g-returns" className={field} value={contract.returns ?? ""} placeholder="What it hands back"
              onChange={e => setContract({ returns: e.target.value })} />
          </div>
          <div>
            <label className={label} htmlFor="g-never">Never (one per line)</label>
            <textarea id="g-never" rows={3} className={field} value={neverText}
              onChange={e => setNeverText(e.target.value)} onBlur={() => setContract({ never: lines(neverText) })} />
          </div>
          <div>
            <label className={label} htmlFor="g-notes">Notes</label>
            <textarea id="g-notes" rows={5} className={field} value={spec.guidance?.notes ?? ""}
              placeholder="Left empty, the built-in role's instructions are used"
              onChange={e => update({ ...spec, guidance: { ...spec.guidance, notes: e.target.value } })} />
          </div>
        </section>

        <section aria-labelledby="g-skills" className="space-y-2">
          <h2 id="g-skills" className="text-sm font-semibold text-text">Skills for this agent</h2>
          <p className="text-[11px] text-muted">Attached to this agent only. Nothing is installed for other agents.</p>
          <ul className="flex flex-wrap gap-1.5">
            {skills.map(s => (
              <li key={s} className="flex items-center gap-1 rounded border border-border/60 bg-canvas/60 px-1.5 py-0.5 text-[11px] text-text">
                {s}
                <button type="button" aria-label={`Remove skill ${s}`} className="text-faint hover:text-red"
                  onClick={() => update({ ...spec, skills: skills.filter(x => x !== s) })}>×</button>
              </li>
            ))}
            {skills.length === 0 && <li className="text-[11px] text-faint">No skills attached.</li>}
          </ul>
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); addSkill(); }}>
            <label className="sr-only" htmlFor="g-skill">Skill name</label>
            <input id="g-skill" className={field} value={skillDraft} placeholder="Skill name" onChange={e => setSkillDraft(e.target.value)} />
            <button type="submit" className="shrink-0 rounded-md border border-border/60 px-2.5 text-xs text-muted hover:text-text">Attach</button>
          </form>
        </section>

        <section aria-labelledby="g-expert" className="space-y-2">
          <h2 id="g-expert" className="text-sm font-semibold text-text">Expert</h2>
          <label className="flex items-center gap-2 text-xs text-text">
            <input type="checkbox" checked={isExpert}
              onChange={e => update({ ...spec, expert: e.target.checked ? { domain: "", charter: "" } : null })} />
            This agent is a consultable expert (it answers questions and never edits files)
          </label>
          {isExpert && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={label} htmlFor="g-domain">Domain</label>
                <input id="g-domain" className={field} value={spec.expert!.domain}
                  onChange={e => update({ ...spec, expert: { ...spec.expert!, domain: e.target.value } })} />
              </div>
              <div className="sm:col-span-2">
                <label className={label} htmlFor="g-charter">Charter</label>
                <textarea id="g-charter" rows={3} className={field} value={spec.expert!.charter}
                  placeholder="What this expert answers, and how: e.g. UK VAT and invoicing rules, always citing the source"
                  onChange={e => update({ ...spec, expert: { ...spec.expert!, charter: e.target.value } })} />
              </div>
              <div className="sm:col-span-2 space-y-1.5">
                <div className={label}>Knowledge sources</div>
                <p className="text-[10px] text-faint">Project files or folders are read (within a budget), knowledge-base entries are searched, and URLs are listed for the expert to fetch.</p>
                <ul className="space-y-1">
                  {(spec.expert!.knowledge_sources ?? []).map((src, i) => (
                    <li key={`${src.kind}-${src.ref}-${i}`} className="flex items-center gap-2 text-[11px] text-text">
                      <span className="rounded border border-border/60 px-1 text-muted">{src.kind}</span>
                      <span className="min-w-0 flex-1 truncate font-mono">{src.ref}</span>
                      <button type="button" aria-label={`Remove source ${src.ref}`} className="text-faint hover:text-red"
                        onClick={() => update({ ...spec, expert: { ...spec.expert!, knowledge_sources: (spec.expert!.knowledge_sources ?? []).filter((_, j) => j !== i) } })}>×</button>
                    </li>
                  ))}
                </ul>
                <form className="flex gap-2" onSubmit={e => {
                  e.preventDefault();
                  const ref = sourceDraft.ref.trim();
                  if (!ref) return;
                  update({ ...spec, expert: { ...spec.expert!, knowledge_sources: [...(spec.expert!.knowledge_sources ?? []), { kind: sourceDraft.kind, ref }] } });
                  setSourceDraft({ kind: sourceDraft.kind, ref: "" });
                }}>
                  <label className="sr-only" htmlFor="g-src-kind">Source kind</label>
                  <select id="g-src-kind" className={`${field} w-24`} value={sourceDraft.kind}
                    onChange={e => setSourceDraft({ ...sourceDraft, kind: e.target.value as SourceKind })}>
                    <option value="path">path</option><option value="kb">kb</option><option value="url">url</option>
                  </select>
                  <label className="sr-only" htmlFor="g-src-ref">Source</label>
                  <input id="g-src-ref" className={field} value={sourceDraft.ref} placeholder="docs/vat.md, a KB name, or a URL"
                    onChange={e => setSourceDraft({ ...sourceDraft, ref: e.target.value })} />
                  <button type="submit" className="shrink-0 rounded-md border border-border/60 px-2.5 text-xs text-muted hover:text-text">Add source</button>
                </form>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
