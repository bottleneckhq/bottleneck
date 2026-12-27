import { z } from "zod";

/** Agents that can answer a one-off request in a fixed format with every tool turned off. */
export const searchProviders = ["claude", "codex"] as const;
export type SearchProvider = (typeof searchProviders)[number];

export const searchAgentSchema = z.object({
  provider: z.enum(searchProviders),
  /** Null uses the provider's small, fast model. */
  model: z.string().trim().min(1).nullable(),
});
/** The agent that finds tasks by meaning. */
export type SearchAgent = z.output<typeof searchAgentSchema>;
