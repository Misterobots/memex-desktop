/**
 * Explicit QA/developer escape hatch for running a second Electron instance
 * without reading or writing the user's normal Memex profile. This must run
 * before app.whenReady(), because every store and the managed runtime derive
 * their paths from Electron's `userData` location.
 */
export function applyUserDataOverride(
  target: { setPath(name: "userData", path: string): void },
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const path = environment.MEMEX_USER_DATA_DIR?.trim();
  if (!path) return null;
  target.setPath("userData", path);
  return path;
}
