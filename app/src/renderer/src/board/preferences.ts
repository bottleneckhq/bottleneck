import { agentProviders, agentProviderSchema, type AgentProvider } from "#schema";

type ProviderDefaults = Pick<AgentDefaults, "model" | "effortLevel">;

export interface AgentDefaults {
  provider: AgentProvider;
  model: string | null;
  effortLevel: string | null;
  providerDefaults?: Partial<Record<AgentProvider, ProviderDefaults>>;
}

export const defaultsKey = "agent.defaults";
export const initialDefaults: AgentDefaults = { provider: "codex", model: null, effortLevel: null };

/** Settings values are JSON; tolerate missing or malformed values from older clients. */
export function readDefaults(value: unknown): AgentDefaults {
  const fields = objectFields(value);
  const provider = agentProviderSchema.safeParse(fields["provider"]);
  const saved = objectFields(fields["providerDefaults"]);
  const providerDefaults: NonNullable<AgentDefaults["providerDefaults"]> = {};
  for (const name of agentProviders) {
    const preferences = saved[name];
    if (preferences && typeof preferences === "object" && !Array.isArray(preferences))
      providerDefaults[name] = readModelDefaults(objectFields(preferences));
  }
  return {
    provider: provider.success ? provider.data : "codex",
    ...readModelDefaults(fields),
    ...(Object.keys(providerDefaults).length ? { providerDefaults } : {}),
  };
}

function objectFields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readModelDefaults(fields: Record<string, unknown>): ProviderDefaults {
  const text = (key: string) =>
    typeof fields[key] === "string" && fields[key].trim() ? fields[key].trim() : null;
  return { model: text("model"), effortLevel: text("effortLevel") };
}

function rememberProvider(defaults: AgentDefaults) {
  return {
    [defaults.provider]: { model: defaults.model, effortLevel: defaults.effortLevel },
  };
}

/** Keep each provider's choices, including an explicit CLI default. */
export function selectDefaultProvider(
  defaults: AgentDefaults,
  provider: AgentProvider,
): AgentDefaults {
  if (provider === defaults.provider) return defaults;
  const providerDefaults = { ...defaults.providerDefaults, ...rememberProvider(defaults) };
  return {
    provider,
    model: providerDefaults[provider]?.model ?? null,
    effortLevel: providerDefaults[provider]?.effortLevel ?? null,
    providerDefaults,
  };
}

/** Retain the active fields for execution and older clients, saving all choices together. */
export function defaultsValue(previous: unknown, next: AgentDefaults) {
  const fields = objectFields(previous);
  const current = readDefaults(previous);
  return {
    ...fields,
    ...next,
    providerDefaults: {
      ...objectFields(fields["providerDefaults"]),
      ...rememberProvider(current),
      ...next.providerDefaults,
      ...rememberProvider(next),
    },
  };
}
