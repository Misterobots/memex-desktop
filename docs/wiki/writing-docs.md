# Writing these docs

These pages are the one source of user documentation. They live in the repository and two places read them:

- **The app**: the Help view (sidebar > Help, or Ctrl+K "Help") bundles them when the app is built, so they work offline and match the installed version.
- **The website**: `website/docs.html` loads the same Markdown files and renders them in the browser.

## Where things are

```
docs/wiki/
  _sidebar.json      the navigation: sections and pages, in order
  index.md           the Welcome page
  <slug>.md          one file per page
```

## Adding a page

1. Create `docs/wiki/<slug>.md`. The slug is lowercase with dashes, like `getting-started`.
2. Start it with one `# Title` heading.
3. Add it to `_sidebar.json` under the right section: `{ "slug": "<slug>", "title": "<Title>" }`.
4. Link to other pages with relative links: `[Teams](teams.md)`. Both the app and the website turn these into page links.

A test checks that every page in the sidebar exists, every page is in the sidebar, and every `.md` link points at a real page.

## Style

- Write for the person using the app. Say what to click and what happens; leave internals to the Contributors section.
- Use the exact labels the app shows, in **bold**.
- Short sentences, active voice, no marketing language.
- When something is new, partial or not tested yet, say so plainly.
- Code, file names and commands in `backticks`.

## Keeping them true

When a change alters something a page describes, update the page in the same change. The design specs in `docs/specs/` have a freshness check (`npm run docs:check`); these pages rely on review.
