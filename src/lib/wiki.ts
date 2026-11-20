/// <reference types="vite/client" />
/**
 * The user docs (docs/wiki), bundled into the app at build time so Help works offline and matches this version.
 * The website reads the same files (website/docs.html); see docs/wiki/writing-docs.md.
 */
import sidebar from "../../docs/wiki/_sidebar.json";

const raw = import.meta.glob("../../docs/wiki/*.md", { eager: true, query: "?raw", import: "default" }) as Record<string, string>;

export interface WikiPageRef { slug: string; title: string }
export interface WikiSection { title: string; pages: WikiPageRef[] }

export const WIKI_PAGES: Record<string, string> = Object.fromEntries(
  Object.entries(raw).map(([path, text]) => [path.split("/").pop()!.replace(/\.md$/, ""), text]),
);
export const WIKI_SECTIONS: WikiSection[] = (sidebar as { sections: WikiSection[] }).sections;
export const WIKI_HOME = "index";

export function wikiTitle(slug: string): string {
  for (const s of WIKI_SECTIONS) for (const p of s.pages) if (p.slug === slug) return p.title;
  return slug;
}

/** A link inside a page: `teams.md`, `./teams.md#edges` -> the page it opens, or null for anything else. */
export function wikiLinkTarget(href: string | undefined): { slug: string; hash: string } | null {
  if (!href || /^[a-z]+:/i.test(href) || href.startsWith("/")) return null;
  const m = /^(?:\.\/)?([a-z0-9-]+)\.md(#[\w-]*)?$/i.exec(href);
  if (!m || !(m[1] in WIKI_PAGES)) return null;
  return { slug: m[1], hash: m[2] ?? "" };
}

/** Pages whose title or text contains every word of the query, title matches first. */
export function searchWiki(query: string, limit = 4): WikiPageRef[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = WIKI_SECTIONS.flatMap((s) => s.pages);
  const inTitle = all.filter((p) => words.every((w) => p.title.toLowerCase().includes(w)));
  const inText = all.filter((p) => !inTitle.includes(p) && words.every((w) => (WIKI_PAGES[p.slug] ?? "").toLowerCase().includes(w)));
  return [...inTitle, ...inText].slice(0, limit);
}

// A palette pick has to survive the Help view not being mounted yet.
let pendingPage: string | null = null;
export function requestHelpPage(slug: string): void { pendingPage = slug; }
export function consumeHelpPage(): string | null {
  const p = pendingPage;
  pendingPage = null;
  return p;
}
