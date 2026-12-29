import { agentProviders, agentProviderSchema, type AgentProvider } from "#schema";
import { z } from "zod";

import {
  searchAgentSchema,
  searchProviders,
  type SearchAgent,
} from "../../../shared/agent-search.js";
import { providerVisible, type AgentVisibility } from "./agent-visibility.js";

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

export const linksKey = "ui.links";
const linkPreferencesSchema = z.object({
  /** Where a click opens a web page. Without panes, it opens in the browser. */
  web: z.enum(["browser", "pane"]).catch("pane"),
  /** `app` previews a file in Bottleneck when it can. */
  file: z.enum(["app", "defaultApp"]).catch("app"),
});
export type LinkPreferences = z.output<typeof linkPreferencesSchema>;
export const initialLinkPreferences: LinkPreferences = { web: "pane", file: "app" };

export function readLinkPreferences(value: unknown): LinkPreferences {
  return linkPreferencesSchema.safeParse(value).data ?? initialLinkPreferences;
}

export const conversationWidthKey = "ui.conversationWidth";
/** The widest the task conversation's text gets. `TaskDetail.module.css` sets each width. */
const conversationWidthSchema = z.enum(["narrow", "standard", "wide", "full"]).catch("standard");
export type ConversationWidth = z.output<typeof conversationWidthSchema>;
export const initialConversationWidth: ConversationWidth = "standard";

export function readConversationWidth(value: unknown): ConversationWidth {
  return conversationWidthSchema.parse(value);
}

export const agentSearchKey = "search.agent";
/** A null provider turns agent search off. */
const agentSearchSchema = z.union([searchAgentSchema, z.object({ provider: z.null() })]);
export type AgentSearchChoice = z.output<typeof agentSearchSchema>;

/** The saved choice, or null to choose automatically. */
export function readAgentSearch(value: unknown): AgentSearchChoice | null {
  return agentSearchSchema.safeParse(value).data ?? null;
}

/**
 * The agent that searches, or null when none does. Automatic uses the default agent for new tasks,
 * so tasks never go to a provider the user hasn't chosen. Hidden agents don't search either.
 */
export function searchAgent(
  choice: AgentSearchChoice | null,
  defaults: AgentDefaults,
  visibility: AgentVisibility,
): SearchAgent | null {
  const automatic = searchProviders.find((provider) => provider === defaults.provider);
  const agent = choice ?? (automatic ? { provider: automatic, model: null } : { provider: null });
  return agent.provider && providerVisible(visibility, agent.provider) ? agent : null;
}
