import type { SwitchContext } from "#api";
import type { AgentProvider } from "#schema";

import type { SwitchChoice, SwitchPreference } from "../../shared/agent-switch.js";
import type { ResumeEstimate } from "../../shared/ipc.js";
import type { Price } from "../usage/prices.js";
import { entryCost } from "../usage/report.js";

/** Below this, rereading a context costs little enough to keep all of it. */
export const smallSwitch = 60_000;
/** About 1,000 words. */
export const summaryTokens = 1_500;

const hour = 3_600_000;

/** A session as its last request left it. */
export interface SessionState {
  contextTokens: number | null;
  /** Whether its prompt cache still works on the model it last ran on; null when unknown. */
  warm: boolean | null;
}

export function sessionState(cache: ResumeEstimate["cache"] | null, now: number): SessionState {
  if (!cache) return { contextTokens: null, warm: null };
  return {
    contextTokens: cache.contextTokens,
    warm:
      "observedAt" in cache
        ? // Codex reports no lifetime. Its caches usually last this long.
          now < cache.observedAt + hour
        : cache.expiresAt === null
          ? null
          : now < cache.expiresAt,
  };
}

interface Agent {
  provider: AgentProvider;
  /** Null when its price is unknown. */
  price: Price | null;
}

export interface SwitchInput {
  preference: SwitchPreference;
  from: Agent;
  to: Agent;
  /** The last turn's session, when its agent can summarize it. */
  summarizable: SessionState | null;
  /** The session `full` would continue. */
  resumable: (SessionState & { onTargetModel: boolean; promptTokens: number }) | null;
  /** The size of the first prompt when starting over, apart from the summary itself. */
  recentTokens: number;
  exchangeTokens: number;
}

interface Request {
  uncached?: number | null;
  cached?: number | null;
  output?: number;
}

/**
 * What one request costs, caching everything it sends. Claude Code's subscription caches last an
 * hour, which costs more to write than the listed price.
 */
function requestCost(
  { provider, price }: Agent,
  { uncached = 0, cached = 0, output = 0 }: Request,
) {
  if (!price || uncached === null || cached === null) return null;
  const cost = entryCost(
    {
      id: "",
      provider,
      session: "",
      at: 0,
      model: "",
      vendor: "",
      input: 0,
      cacheRead: cached,
      cacheWrite: uncached,
      hourCacheWrite: provider === "claude" ? uncached : 0,
      output,
      fast: false,
    },
    price,
  );
  return cost.input + cost.cacheRead + cost.cacheWrite + cost.output;
}

const sum = (...values: (number | null)[]) =>
  values.reduce<number | null>(
    (total, value) => (total === null || value === null ? null : total + value),
    0,
  );

/**
 * The ways a task can carry its context to another model or agent, with what each costs once. The
 * new session's own instructions and tools are left out, since every choice but `full` sends them.
 */
export function switchChoices(input: SwitchInput): {
  choices: SwitchChoice[];
  preselected: SwitchContext;
} {
  const { from, to, summarizable, resumable, recentTokens, exchangeTokens } = input;
  const choices: SwitchChoice[] = [];
  if (resumable) {
    const { contextTokens, promptTokens } = resumable;
    const cached = resumable.onTargetModel && resumable.warm === true;
    const uncachedTokens = cached ? promptTokens : sum(contextTokens, promptTokens);
    const cachedTokens = cached ? contextTokens : 0;
    choices.push({
      context: "full",
      uncachedTokens,
      cachedTokens: cachedTokens ?? 0,
      costUsd: requestCost(to, { uncached: uncachedTokens, cached: cachedTokens }),
    });
  }
  if (summarizable) {
    const { contextTokens, warm } = summarizable;
    const handoff = exchangeTokens + summaryTokens;
    choices.push({
      context: "summary",
      // Without knowing better, assume the old session has to be reread in full.
      uncachedTokens: warm ? handoff : sum(contextTokens, handoff),
      cachedTokens: warm ? (contextTokens ?? 0) : 0,
      costUsd: sum(
        requestCost(from, {
          ...(warm ? { cached: contextTokens } : { uncached: contextTokens }),
          output: summaryTokens,
        }),
        requestCost(to, { uncached: handoff }),
      ),
    });
  }
  choices.push({
    context: "new",
    uncachedTokens: recentTokens,
    cachedTokens: 0,
    costUsd: requestCost(to, { uncached: recentTokens }),
  });
  return { choices, preselected: preselect(input) };
}

function preselect({ preference, summarizable, resumable }: SwitchInput): SwitchContext {
  if (preference === "least") return "new";
  if (preference === "most") return resumable ? "full" : summarizable ? "summary" : "new";
  // While the old cache works, a summary costs little and saves rereading everything.
  const cheapSummary = summarizable?.warm === true;
  if (!resumable) return cheapSummary ? "summary" : "new";
  const { contextTokens, onTargetModel, warm } = resumable;
  const cheapToKeep =
    contextTokens === null || contextTokens <= smallSwitch || (onTargetModel && warm === true);
  return cheapToKeep || !cheapSummary ? "full" : "summary";
}
