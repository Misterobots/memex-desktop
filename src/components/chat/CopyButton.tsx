import { useState } from "react";

/** A small copy-to-clipboard button for commands and code. Shows "Copied" briefly. */
export function CopyButton({ text, label = "Copy", className = "" }: { text: string; label?: string; className?: string }) {
  const [state, setState] = useState<"" | "done" | "failed">("");
  const copy = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation(); // inside a <summary> it must not toggle the disclosure
    try {
      await navigator.clipboard.writeText(text);
      setState("done");
    } catch {
      setState("failed");
    }
    window.setTimeout(() => setState(""), 1500);
  };
  return <button type="button" onClick={(event) => void copy(event)} aria-label={label} title={label}
    className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[0.714rem] text-faint hover:bg-surface2 hover:text-text ${className}`}>
    <svg aria-hidden width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></svg>
    <span>{state === "done" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}</span>
  </button>;
}
