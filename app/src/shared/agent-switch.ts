import type { AgentProvider } from "#schema";
import type { SwitchContext } from "#api";

/**
 * Agents a started task can move to. OpenCode and Antigravity are left out because they shouldn't
 * be sent replayed history; a task can still leave them.
 */
export const switchTargets: readonly AgentProvider[] = ["claude", "codex", "grok"];

/** Which way of carrying context is picked when a task changes model or agent. */
export const switchPreferences = ["balanced", "most", "least"] as const;
export type SwitchPreference = (typeof switchPreferences)[number];

export const switchPreferenceKey = "agent.switchContext";

export const readSwitchPreference = (value: unknown): SwitchPreference =>
  switchPreferences.find((preference) => preference === value) ?? "balanced";

/** Whether two saved models are the same choice. A run stores no model as `cli-default`. */
export const sameModel = (a: string | null, b: string | null): boolean =>
  (a ?? "cli-default") === (b ?? "cli-default");

/** One way of carrying a task's context over, with what it would take. */
export interface SwitchChoice {
  context: SwitchContext;
  /** Tokens sent uncached, or null when the context's size is unknown. */
  uncachedTokens: number | null;
  /** Tokens reread from a warm cache, which cost a fraction of the uncached rate. */
  cachedTokens: number;
  /** The one-time cost at API prices, or null when a size or price is unknown. */
  costUsd: number | null;
}

export interface SwitchOptions {
  /** Only what is possible now, with the most context first. */
  choices: SwitchChoice[];
  preselected: SwitchContext;
  /** What the task will do if nothing else is picked, when it was already saved with this change. */
  saved: SwitchContext | null;
  /** `full` continues an earlier session of this agent instead of the latest one. */
  earlierSession: boolean;
}

export interface SwitchOptionsRequest {
  taskId: string;
  provider: AgentProvider;
  /** Null for the agent's own default. */
  model: string | null;
  /** The model the agent reports as its default, to price a null `model`. */
  defaultModel: string | null;
}
