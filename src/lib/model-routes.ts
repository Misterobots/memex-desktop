/** Routes for the model picked in the composer (see electron/engine-status.ts selectedModelRoutes). */
import type { RoleEngineRoute } from "../../electron/routing-config";
import { desktop } from "./desktop";

/**
 * Fill the roles nobody assigned with a route to the engine serving the picked model. The runtime can only
 * reach an Ollama other than its own default through a role route, so a model from a discovered engine (a
 * Docker Ollama, a GPU lane) would otherwise be refused as unknown. Roles with their own assignment keep it.
 */
export async function withSelectedModelRoutes(
  model: string | undefined, roleModels: Record<string, string>, roleRoutes: Record<string, RoleEngineRoute>,
): Promise<Record<string, RoleEngineRoute>> {
  const bridge = desktop();
  const name = (model ?? "").trim();
  if (!name || !bridge?.routing?.modelRoutes) return roleRoutes;
  let routes: Record<string, RoleEngineRoute> = {};
  try { routes = (await bridge.routing.modelRoutes(name)) ?? {}; } catch { return roleRoutes; }
  const merged = { ...roleRoutes };
  for (const [role, route] of Object.entries(routes)) if (!merged[role] && !roleModels[role]) merged[role] = route;
  return merged;
}
