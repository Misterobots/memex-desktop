import { desktop } from "./desktop";

/**
 * Visible notices for roles whose routed engine is missing or not answering, one
 * sentence each ("<role>: engine '<id>' isn't available — using your default <model>.").
 * Main already substituted `routing.default` in the role routes this run sends; this only
 * reports it. Never throws: no bridge or no `runPlan` means no notices.
 */
export async function runRoleNotices(): Promise<string[]> {
  const runPlan = desktop()?.routing?.runPlan;
  if (!runPlan) return [];
  try {
    return (await runPlan())?.notices ?? [];
  } catch {
    return [];
  }
}
