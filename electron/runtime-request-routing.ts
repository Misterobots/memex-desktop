/** URL routing for requests that were prepared before a managed runtime became ready. */
export interface RuntimeUrlMapping {
  savedBase: string;
  effectiveBase: string;
}

function matchBase(target: URL, base: URL): string | null {
  if (target.origin !== base.origin) return null;
  const basePath = base.pathname.replace(/\/+$/, "") || "/";
  if (basePath === "/") return target.pathname;
  if (target.pathname === basePath) return "";
  return target.pathname.startsWith(`${basePath}/`) ? target.pathname.slice(basePath.length) : null;
}

/**
 * Authorize against the current profile endpoints, while allowing an in-flight
 * renderer request to follow the saved endpoint onto the managed endpoint that
 * now overrides it. Matching uses URL origin and path boundaries, never a raw
 * string prefix, so e.g. `runtime.example.evil` cannot pass as `runtime.example`.
 */
export function routeRuntimeRequestUrl(
  rawTarget: string,
  allowedBases: string[],
  mappings: RuntimeUrlMapping[] = [],
): string | null {
  let target: URL;
  try { target = new URL(rawTarget); } catch { return null; }

  for (const rawBase of allowedBases.filter(Boolean)) {
    try {
      if (matchBase(target, new URL(rawBase)) !== null) return target.toString();
    } catch { /* Ignore malformed configured endpoints. */ }
  }

  for (const { savedBase, effectiveBase } of mappings) {
    if (!savedBase || !effectiveBase || savedBase === effectiveBase) continue;
    try {
      const saved = new URL(savedBase);
      const effective = new URL(effectiveBase);
      const suffix = matchBase(target, saved);
      if (suffix === null) continue;
      const effectivePath = effective.pathname.replace(/\/+$/, "");
      target.pathname = `${effectivePath}${suffix}` || "/";
      target.host = effective.host;
      target.protocol = effective.protocol;
      return target.toString();
    } catch { /* Ignore malformed mappings; the caller will reject the URL. */ }
  }
  return null;
}
