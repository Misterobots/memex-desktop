/** Help: the user docs from docs/wiki, bundled with the app (see src/lib/wiki.ts). */
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useEffect, useMemo, useRef, useState } from "react";
import { consumeHelpPage, WIKI_HOME, WIKI_PAGES, WIKI_SECTIONS, wikiLinkTarget, wikiTitle } from "../../lib/wiki";

export function HelpView() {
  const [slug, setSlug] = useState<string>(() => {
    const want = consumeHelpPage();
    return want && want in WIKI_PAGES ? want : WIKI_HOME;
  });
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { body.current?.scrollTo?.({ top: 0 }); }, [slug]);

  const components = useMemo<Components>(() => ({
    a: ({ href, children }) => {
      const target = wikiLinkTarget(href);
      if (target) {
        return <a href={`#${target.slug}`} className="text-accent underline"
          onClick={(e) => { e.preventDefault(); setSlug(target.slug); }}>{children}</a>;
      }
      return <a href={href} target="_blank" rel="noreferrer" className="text-accent underline">{children}</a>;
    },
    pre: ({ children }) => <pre className="my-3 overflow-x-auto rounded-lg border border-border bg-terminal p-3 font-mono text-xs">{children}</pre>,
    table: ({ children }) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-sm">{children}</table></div>,
  }), []);

  return (
    <div className="flex min-h-0 flex-1 bg-canvas">
      <nav aria-label="Help pages" className="w-56 shrink-0 overflow-y-auto border-r border-border/60 p-3 text-sm">
        {WIKI_SECTIONS.map((section) => (
          <div key={section.title} className="mb-4">
            <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wide text-faint">{section.title}</p>
            {section.pages.map((p) => (
              <button key={p.slug} type="button" aria-current={p.slug === slug ? "page" : undefined}
                onClick={() => setSlug(p.slug)}
                className={`block w-full rounded-md px-2 py-1 text-left ${p.slug === slug ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"}`}>
                {p.title}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div ref={body} className="min-w-0 flex-1 overflow-y-auto">
        <article aria-label={wikiTitle(slug)} className="message-markdown mx-auto max-w-3xl px-6 py-6 text-text leading-relaxed break-words">
          <Markdown remarkPlugins={[remarkGfm]} components={components}>{WIKI_PAGES[slug] ?? ""}</Markdown>
        </article>
      </div>
    </div>
  );
}
