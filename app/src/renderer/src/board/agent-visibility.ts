import { agentProviders, type AgentProvider } from "#schema";
import { createContext, useContext } from "react";

export interface AgentVisibility {
  disabledProviders: AgentProvider[];
  disabledModels: Partial<Record<AgentProvider, string[]>>;
  /** Native permission mode IDs hidden from mode pickers and Shift+Tab. */
  disabledModes?: Partial<Record<AgentProvider, string[]>>;
}

export const visibilityKey = "agent.visibility";
export const initialVisibility: AgentVisibility = { disabledProviders: [], disabledModels: {} };
export const AgentVisibilityContext = createContext(initialVisibility);
export const useAgentVisibility = () => useContext(AgentVisibilityContext);

export function readVisibility(value: unknown): AgentVisibility {
  const fields = objectFields(value);
  const disabled = strings(fields["disabledProviders"]);
  const models = objectFields(fields["disabledModels"]);
  const modes = objectFields(fields["disabledModes"]);
  return {
    disabledProviders: agentProviders.filter((provider) => disabled.includes(provider)),
    disabledModels: Object.fromEntries(
      agentProviders.map((provider) => [provider, strings(models[provider])]),
    ),
    disabledModes: Object.fromEntries(
      agentProviders.map((provider) => [provider, strings(modes[provider])]),
    ),
  };
}

export function visibilityValue(previous: unknown, next: AgentVisibility) {
  const fields = objectFields(previous);
  return {
    ...fields,
    ...next,
    disabledModels: { ...objectFields(fields["disabledModels"]), ...next.disabledModels },
    disabledModes: { ...objectFields(fields["disabledModes"]), ...next.disabledModes },
  };
}

function objectFields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === "string" && !!item))]
    : [];
}

export function providerVisible(visibility: AgentVisibility, provider: AgentProvider) {
  return !visibility.disabledProviders.includes(provider);
}

export function modelVisible(visibility: AgentVisibility, provider: AgentProvider, model: string) {
  return (
    providerVisible(visibility, provider) && !visibility.disabledModels[provider]?.includes(model)
  );
}

export const hiddenModes = (visibility: AgentVisibility, provider: AgentProvider) =>
  visibility.disabledModes?.[provider] ?? [];

/** Hidden modes leave pickers, but a task's current or pending mode stays listed. */
export function visibleModes<Mode extends { id: string }>(
  visibility: AgentVisibility,
  provider: AgentProvider,
  modes: Mode[],
  keep: (string | null | undefined)[] = [],
) {
  const hidden = hiddenModes(visibility, provider);
  return modes.filter((mode) => !hidden.includes(mode.id) || keep.includes(mode.id));
}
