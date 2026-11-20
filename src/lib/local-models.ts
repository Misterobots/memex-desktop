/**
 * The models Memex can actually use, as armory items.
 *
 * The shipped catalog lists model *repositories* (DeepSeek-V3, Llama…), most of which no engine on this machine
 * serves. The Core Model and Utility Belt planes therefore also list every model a configured engine serves, first,
 * under ids `local:<engine>/<model>`. Equipping one as the Core Model pins the agent to that engine and model.
 */
import type { EngineModel } from "./buildsheet";
import type { Catalog, CatalogItem } from "./catalog";

export const LOCAL_PREFIX = "local:";
const MODEL_PLANES = ["weapon", "belt"] as const;

export const localModelId = (m: EngineModel) => `${LOCAL_PREFIX}${m.engine}/${m.model}`;
export const isLocalModelId = (id: string | null | undefined): id is string => !!id && id.startsWith(LOCAL_PREFIX);

/** `local:<engine>/<model>` -> the engine and model, or null. The engine id never contains a slash. */
export function parseLocalModelId(id: string | null | undefined): EngineModel | null {
  if (!isLocalModelId(id)) return null;
  const rest = id.slice(LOCAL_PREFIX.length);
  const cut = rest.indexOf("/");
  if (cut <= 0 || cut === rest.length - 1) return null;
  return { engine: rest.slice(0, cut), model: rest.slice(cut + 1) };
}

function item(m: EngineModel, served: boolean): CatalogItem {
  return {
    id: localModelId(m), name: m.model, maker: m.engine, rarity: "common", stats: {}, use_when: [],
    desc: served ? `Served by ${m.engine}. Equipping it as the Core Model pins this agent to it.`
      : `Saved on this agent, but ${m.engine} doesn't serve it right now.`,
  };
}

/**
 * The catalog with the served models added to the model planes, first. Local models already saved on the build
 * (`keep`) stay listed even when the engines can't be read yet or no longer serve them, so opening a build never
 * drops its model.
 */
export function withLocalModels(catalog: Catalog, served: EngineModel[] | null, keep: Array<string | null | undefined> = []): Catalog {
  const rows = new Map<string, CatalogItem>();
  for (const m of served ?? []) rows.set(localModelId(m), item(m, true));
  for (const id of keep) {
    const m = parseLocalModelId(id);
    if (m && !rows.has(localModelId(m))) rows.set(localModelId(m), item(m, false));
  }
  if (!rows.size) return catalog;
  const extra = [...rows.values()];
  const items = { ...catalog.items };
  for (const plane of MODEL_PLANES) {
    const base = (catalog.items[plane] ?? []).filter((i) => !isLocalModelId(i.id));
    items[plane] = [...extra, ...base];
  }
  return { ...catalog, items };
}
