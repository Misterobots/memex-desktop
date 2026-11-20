/**
 * Lessons (plan D4): what each role has learned from earlier runs. View, edit, pin (always recalled) and
 * retire (never recalled, can be restored). Promote a lesson up to a team's culture or the project's
 * guidance (`.memex/guidance.md`), after reviewing exactly what will change.
 */
import { useCallback, useEffect, useState } from "react";
import { SPEC_ROLES } from "../../lib/deck-format";
import { consumeAgentsTarget } from "../../lib/agent-search";
import {
  deleteLesson, editLesson, listLessons, promoteLesson, restoreLesson,
  type Lesson, type Promotion,
} from "../../lib/lessons-api";
import { listSpecs } from "../../lib/specs-api";
import { showUndoToast } from "../../lib/undo-toast";

const field = "w-full rounded-md border border-border/60 bg-surface2 px-2.5 py-1.5 text-xs text-text focus:outline-none focus:ring-1 focus:ring-accent/60";
const btn = "rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted hover:text-text disabled:opacity-50";

function when(ts?: number) {
  return ts ? new Date(ts * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
}

/** The lines `after` adds to `before`, for the review step. */
export function addedLines(before: string, after: string): string[] {
  const had = new Set(before.split("\n"));
  return after.split("\n").filter(l => l.trim() && !had.has(l));
}

function PromoteReview({ role, lesson, teams, onDone }: {
  role: string; lesson: Lesson; teams: Array<{ ref: string; name: string }>; onDone: (message: string) => void;
}) {
  const [target, setTarget] = useState<"team" | "project">("team");
  const [teamRef, setTeamRef] = useState(teams[0]?.ref ?? "");
  const [review, setReview] = useState<Promotion | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const body = (dry_run: boolean) => ({ target, dry_run, ...(target === "team" ? { team_ref: teamRef } : {}) });

  const preview = async () => {
    setBusy(true); setError(""); setReview(null);
    const r = await promoteLesson(role, lesson.key, body(true));
    setBusy(false);
    if (r.ok) setReview(r.value); else setError(r.error);
  };
  const confirm = async () => {
    setBusy(true); setError("");
    const r = await promoteLesson(role, lesson.key, body(false));
    setBusy(false);
    if (r.ok) onDone(`Promoted to ${r.value.where}.`); else setError(r.error);
  };

  return (
    <div className="mt-2 space-y-2 rounded-md border border-accent/30 bg-accent/5 p-2.5" aria-label="Promote lesson">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted">Promote to</span>
        <select aria-label="Promotion target" className={`${field} w-auto`} value={target}
          onChange={e => { setTarget(e.target.value as "team" | "project"); setReview(null); }}>
          <option value="team">a team's culture</option>
          <option value="project">this project's guidance</option>
        </select>
        {target === "team" && (
          <select aria-label="Team" className={`${field} w-auto`} value={teamRef} onChange={e => { setTeamRef(e.target.value); setReview(null); }}>
            {teams.map(t => <option key={t.ref} value={t.ref}>{t.name}</option>)}
          </select>
        )}
        <button type="button" className={btn} disabled={busy || (target === "team" && !teamRef)} onClick={() => void preview()}>Review</button>
      </div>
      {review && (
        <div className="space-y-1.5 text-[11px]">
          <div className="text-muted">Will change <span className="font-mono text-text">{review.where}</span>:</div>
          {review.changed ? (
            <pre className="whitespace-pre-wrap rounded bg-canvas/60 p-2 text-text">
              {addedLines(review.before, review.after).map(l => <span key={l} className="block text-green">+ {l}</span>)}
            </pre>
          ) : <div className="text-faint">It's already there; nothing would change.</div>}
          <div className="flex gap-2">
            <button type="button" disabled={busy || !review.changed} onClick={() => void confirm()}
              className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-canvas hover:bg-accentdim disabled:opacity-50">Promote</button>
            <button type="button" className={btn} onClick={() => onDone("")}>Cancel</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-[11px] text-red">{error}</p>}
    </div>
  );
}

export function LessonsView() {
  const [role, setRole] = useState<string>(() => consumeAgentsTarget("lessons")?.role ?? "coder");
  const [items, setItems] = useState<Lesson[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null);
  const [promoting, setPromoting] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const [teams, setTeams] = useState<Array<{ ref: string; name: string }>>([]);

  const load = useCallback(async () => {
    setError("");
    const r = await listLessons(role);
    if (r.ok) setItems(r.value.lessons); else { setItems([]); setError(r.error); }
  }, [role]);
  useEffect(() => { setItems(null); void load(); }, [load]);
  useEffect(() => {
    void listSpecs().then(r => { if (r.ok) setTeams(r.value.teams.filter(t => t.issues.length === 0 && !(t.namespace === "user" && t.extends)).map(t => ({ ref: t.ref, name: t.name }))); });
  }, []);

  const patch = async (lesson: Lesson, change: Partial<Lesson>) => {
    const r = await editLesson(role, lesson.key, change);
    if (!r.ok) { setError(r.error); return false; }
    setItems(list => (list ?? []).map(l => l.key === lesson.key ? { ...l, ...r.value, key: l.key } : l));
    return true;
  };

  const retire = async (lesson: Lesson) => {
    if (!(await patch(lesson, { retired: true }))) return;
    showUndoToast({ message: "Lesson retired. Workers no longer see it.", onUndo: () => { void patch(lesson, { retired: false }); } });
  };

  const remove = async (lesson: Lesson) => {
    if (!window.confirm("Delete this lesson? Retire it instead if you might want it back later.")) return;
    const r = await deleteLesson(role, lesson.key);
    if (!r.ok) { setError(r.error); return; }
    setItems(list => (list ?? []).filter(l => l.key !== lesson.key));
    const deleted = r.value.deleted;
    showUndoToast({ message: "Lesson deleted.", onUndo: async () => { const back = await restoreLesson(role, deleted); if (back.ok) await load(); else setError(back.error); } });
  };

  const shown = (items ?? []).filter(l => showRetired || !l.retired);
  const retiredCount = (items ?? []).filter(l => l.retired).length;

  return (
    <div className="flex-1 overflow-y-auto p-4 lg:p-6">
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-text">Lessons</h1>
            <p className="mt-1 max-w-xl text-sm text-muted">What each role learned from earlier runs. Workers in that role read these before they start.</p>
          </div>
          <label className="text-[11px] text-muted">Role
            <select aria-label="Role" className={`${field} mt-1 w-40`} value={role} onChange={e => setRole(e.target.value)}>
              {SPEC_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        </div>

        {error && <div role="alert" className="rounded-lg border border-yellow/40 bg-yellow/5 p-3 text-xs text-yellow">{error}</div>}
        {notice && <div role="status" className="text-xs text-green">{notice}</div>}

        {items === null ? <div className="text-sm text-muted">Loading lessons…</div>
          : shown.length === 0 && !error ? <div className="rounded-xl border border-dashed border-border/60 p-6 text-center text-sm text-muted">No lessons for the {role} yet. They're written when runs end, get stuck, fail verification or are corrected.</div>
          : (
            <ul className="space-y-2">
              {shown.map(l => (
                <li key={l.key} data-testid={`lesson-${l.key}`} className={`rounded-lg border p-3 ${l.retired ? "border-border/40 opacity-60" : l.pinned ? "border-accent/40" : "border-border/60"}`}>
                  {editing?.key === l.key ? (
                    <form className="space-y-2" onSubmit={e => { e.preventDefault(); void patch(l, { lesson: editing.text }).then(ok => { if (ok) setEditing(null); }); }}>
                      <label className="sr-only" htmlFor={`edit-${l.key}`}>Lesson text</label>
                      <textarea id={`edit-${l.key}`} rows={3} className={field} value={editing.text} onChange={e => setEditing({ key: l.key, text: e.target.value })} />
                      <div className="flex gap-2">
                        <button type="submit" className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-canvas">Save</button>
                        <button type="button" className={btn} onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </form>
                  ) : (
                    <p className="text-sm text-text">{l.pinned && <span className="mr-1 text-accent" title="Pinned: always recalled">📌</span>}{l.lesson}</p>
                  )}
                  <div className="mt-1 text-[11px] text-faint">
                    {[l.trigger?.replace(/_/g, " "), l.situation && `“${l.situation.slice(0, 100)}”`, when(l.created), l.retired && "retired",
                      l.promoted_to?.length && `promoted to ${l.promoted_to.join(", ")}`].filter(Boolean).join(" · ")}
                  </div>
                  {editing?.key !== l.key && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {l.retired ? (
                        <button type="button" className={btn} onClick={() => void patch(l, { retired: false })}>Restore</button>
                      ) : (
                        <>
                          <button type="button" className={btn} onClick={() => setEditing({ key: l.key, text: l.lesson })}>Edit</button>
                          <button type="button" className={btn} onClick={() => void patch(l, { pinned: !l.pinned })}>{l.pinned ? "Unpin" : "Pin"}</button>
                          <button type="button" className={btn} onClick={() => setPromoting(promoting === l.key ? null : l.key)}>Promote…</button>
                          <button type="button" className={btn} onClick={() => void retire(l)}>Retire</button>
                        </>
                      )}
                      <button type="button" className={`${btn} text-red`} onClick={() => void remove(l)}>Delete</button>
                    </div>
                  )}
                  {promoting === l.key && (
                    <PromoteReview role={role} lesson={l} teams={teams}
                      onDone={msg => { setPromoting(null); if (msg) { setNotice(msg); void load(); } }} />
                  )}
                </li>
              ))}
            </ul>
          )}
        {retiredCount > 0 && (
          <button type="button" className="text-[11px] text-muted underline decoration-dotted" onClick={() => setShowRetired(s => !s)}>
            {showRetired ? "Hide" : "Show"} {retiredCount} retired lesson{retiredCount === 1 ? "" : "s"}
          </button>
        )}
      </div>
    </div>
  );
}
