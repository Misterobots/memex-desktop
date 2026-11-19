import type { ReactNode } from "react";
import { jargonText, type JargonTerm } from "../../lib/jargon";

/**
 * Wraps a jargon label so hovering or focusing it explains it in one sentence.
 * `focusable={false}` is for labels already inside a button or menu item, where a
 * nested tab stop would be wrong; the title still shows on hover.
 */
export function Jargon({ term, children, focusable = true }: { term: JargonTerm; children: ReactNode; focusable?: boolean }) {
  const text = jargonText(term);
  return (
    <span
      title={text}
      data-jargon={term}
      tabIndex={focusable ? 0 : undefined}
      aria-label={undefined}
      aria-description={text}
      className="cursor-help decoration-dotted underline-offset-2 hover:underline focus-visible:underline focus:outline-none"
    >
      {children}
    </span>
  );
}
