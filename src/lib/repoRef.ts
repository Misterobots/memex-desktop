/**
 * Turn what a person pastes into a GitHub skill source: `owner/repo`, a repository
 * URL, or a URL into a folder (`.../tree/<ref>/<path>`). Only github.com is accepted;
 * anything else is refused with a reason, never guessed at.
 */
export interface RepoRef { repo: string; /** folder inside the repo, "" for the root or when unspecified */ dir: string; /** true when the input named a folder */ hasDir: boolean }
export type RepoRefResult = { ok: true; ref: RepoRef } | { ok: false; reason: string };

const NAME = /^[A-Za-z0-9_.-]+$/;

export function parseRepoRef(input: string): RepoRefResult {
  const text = input.trim();
  if (!text) return { ok: false, reason: "Enter an owner/repo or a github.com URL." };
  // URL parsing would resolve "main/../x" into "x" and change what was asked for, so
  // dot segments are refused on the raw text, before anything normalises them.
  if (text.split(/[/?#]/).some(seg => seg === ".." || seg === ".")) return { ok: false, reason: "That path is not allowed." };
  let path = text;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || text.startsWith("github.com/") || text.startsWith("www.github.com/")) {
    let url: URL;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { return { ok: false, reason: "That is not a valid URL." }; }
    if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, reason: "Only github.com repositories are supported." };
    if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return { ok: false, reason: "Only github.com repositories are supported." };
    path = url.pathname;
  }
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2) return { ok: false, reason: "A repository is owner/name." };
  const owner = parts[0]!;
  const name = parts[1]!.replace(/\.git$/, "");
  if (!NAME.test(owner) || !NAME.test(name)) return { ok: false, reason: "That owner or repository name has characters GitHub does not allow." };
  let dir = "";
  // .../tree/<ref>/<folder...> — the ref is not honored (installs pin HEAD), the folder is.
  if (parts[2] === "tree" || parts[2] === "blob") dir = parts.slice(4).join("/");
  else if (parts.length > 2) return { ok: false, reason: "Use owner/repo, or a link to a folder (…/tree/main/folder)." };
  if (dir.endsWith("/SKILL.md")) dir = dir.slice(0, -"/SKILL.md".length);
  else if (dir === "SKILL.md") dir = "";
  if (dir.split("/").some(seg => seg === ".." || seg === ".")) return { ok: false, reason: "That folder path is not allowed." };
  return { ok: true, ref: { repo: `${owner}/${name}`, dir, hasDir: dir !== "" } };
}
