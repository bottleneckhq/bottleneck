import type { Operations } from "#api";
import type { AgentProvider } from "#schema";
import type { z } from "zod";
import { claudeAliasName, claudeModelVersion } from "../../../shared/claude-models";
import { api } from "../api";

export type AgentCatalog = z.infer<Operations["agents.catalog"]["output"]>;
export type AgentModel = AgentCatalog["models"][number];
const cached = new Map<AgentProvider, AgentCatalog>();
const pending = new Map<AgentProvider, Promise<AgentCatalog>>();

export function cachedCatalog(provider: AgentProvider) {
  return cached.get(provider);
}
export function loadCatalog(provider: AgentProvider): Promise<AgentCatalog> {
  const existing = pending.get(provider);
  if (existing) return existing;
  const request = api
    .call("agents.catalog", { provider })
    .then((catalog) => {
      cached.set(provider, catalog);
      return catalog;
    })
    .finally(() => {
      pending.delete(provider);
    });
  pending.set(provider, request);
  return request;
}

export function selectedModel(
  catalog: AgentCatalog | undefined,
  model: string | null,
): AgentModel | undefined {
  if (!model) return catalog?.models.find((option) => option.isDefault);
  const listed = catalog?.models.find((option) => option.id === model);
  if (listed || catalog?.provider !== "claude") return listed;
  // A task can be on a version Claude no longer lists, or an alias whose version was never
  // recorded. Borrow the capabilities of the same version, or else its family's newest.
  const version = claudeModelVersion(model);
  const family = version?.alias ?? model;
  const similar =
    catalog.models.find((option) => option.label === version?.label) ??
    catalog.models.find((option) => claudeModelVersion(option.id)?.alias === family);
  if (!similar) return undefined;
  const label = version?.label ?? claudeAliasName(model);
  return { ...similar, id: model, label, isDefault: false };
}

export function catalogModelLabel(catalog: AgentCatalog | undefined, model: string | null) {
  return selectedModel(catalog, model)?.label ?? model ?? undefined;
}

/** Keep a supported effort; otherwise show the new model's reported default instead of blank. */
/** The model's default effort, or the one every model shares when the CLI picks the model. */
export function defaultEffort(catalog: AgentCatalog | undefined, model: string | null) {
  const selected = selectedModel(catalog, model);
  if (selected || model) return selected?.defaultEffort ?? null;
  const shared = new Set(catalog?.models.flatMap((option) => option.defaultEffort ?? []));
  return shared.size === 1 ? [...shared][0]! : null;
}

export function effortAfterModelChange(
  catalog: AgentCatalog | undefined,
  model: string | null,
  effort: string,
): string {
  const next = selectedModel(catalog, model);
  if (next?.supportedEfforts.includes(effort)) return effort;
  return next?.defaultEffort ?? "";
}
