import { useEffect, useRef, useState } from "react";

type Props = {
  onNavigate: (tab: "pulls" | "schedules") => void;
};

const actions = [
  { id: "pulls", label: "Pull requests", detail: "Review tasks and open a PR" },
  { id: "schedules", label: "Scheduled", detail: "Manage recurring work" },
] as const;

export function CodeUtilityMenu({ onNavigate }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const select = (id: typeof actions[number]["id"]) => {
    setOpen(false);
    onNavigate(id);
  };

  // The sidebar's overflow-x-hidden clips an absolute panel, and the button sits
  // near the window's left edge — so the panel is fixed-positioned and clamped
  // into the viewport instead. It stays a DOM child of the ref, so the
  // outside-mousedown close guard still sees menu clicks as inside.
  const rect = open && ref.current ? ref.current.getBoundingClientRect() : null;
  const left = rect ? Math.max(8, Math.min(rect.left, window.innerWidth - 264)) : 0;

  return <div ref={ref} className="relative">
    <button onClick={() => setOpen((value) => !value)} className={`px-2.5 py-1 text-xs rounded-md transition-colors ${open ? "bg-surface2 text-text" : "text-faint hover:text-text"}`}>
      More
    </button>
    {rect && <div className="fixed z-50 w-64 p-1.5 rounded-xl border border-border/60 bg-canvas shadow-2xl" style={{ top: rect.bottom + 8, left }}>
      {actions.map((action) => <button key={action.id} onClick={() => select(action.id)} className="w-full text-left px-3 py-2.5 rounded-lg hover:bg-surface2 transition-colors">
        <span className="block text-sm text-text">{action.label}</span>
        <span className="block mt-0.5 text-[11px] text-muted">{action.detail}</span>
      </button>)}
    </div>}
  </div>;
}
