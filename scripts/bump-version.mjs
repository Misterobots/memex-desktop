// Raises the patch version before every installer build, so each build is a distinct
// release (installer name, ProductVersion, the app's own update checks).
// npm runs it automatically as `prebuild` / `prepackage`. Set MEMEX_NO_BUMP=1 to
// rebuild the current version unchanged.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.MEMEX_NO_BUMP === "1") {
  console.log("[bump-version] MEMEX_NO_BUMP=1, keeping the current version");
  process.exit(0);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = join(root, "package.json");
const pkgText = readFileSync(pkgPath, "utf8");
const pkg = JSON.parse(pkgText);
const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version ?? "");
if (!match) {
  console.error(`[bump-version] package.json version "${pkg.version}" is not MAJOR.MINOR.PATCH; not bumping`);
  process.exit(1);
}
const next = `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;

// Replace only the version line, keeping the file's formatting and line endings.
const replaceVersion = (text, from) =>
  text.replace(new RegExp(`("version":\\s*")${from.replace(/\./g, "\\.")}(")`), `$1${next}$2`);

writeFileSync(pkgPath, replaceVersion(pkgText, pkg.version));

const lockPath = join(root, "package-lock.json");
if (existsSync(lockPath)) {
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  lock.version = next;
  if (lock.packages?.[""]) lock.packages[""].version = next;
  const eol = readFileSync(lockPath, "utf8").includes("\r\n") ? "\r\n" : "\n";
  writeFileSync(lockPath, JSON.stringify(lock, null, 2).replace(/\n/g, eol) + eol);
}

console.log(`[bump-version] ${pkg.version} -> ${next}`);
