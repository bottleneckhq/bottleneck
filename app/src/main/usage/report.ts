import type { operations } from "#api";
import type { AgentProvider, Run, Task } from "#schema";
import type { z } from "zod";

import type { HourUsage, UsageHistory } from "./history.js";
import type { ModelPrices, Price, Rates } from "./prices.js";
import { createSessionReader, type SessionUsage, type UsageEntry } from "./sessions.js";

type UsageReport = z.infer<(typeof operations)["usage.report"]["output"]>;
type UsageRange = UsageReport["range"];
type Cost = NonNullable<UsageReport["usage"][number]["cost"]>;

const rangeDays = { "7d": 7, "30d": 30, "90d": 90, "1y": 365 };

/** The start of each hour or local day in the range, ending with the current one. */
export function usagePeriods(range: UsageRange, now: number): number[] {
  const length = range === "24h" ? 24 : rangeDays[range];
  return Array.from({ length }, (_, index) => {
    const start = new Date(now);
    const back = length - 1 - index;
    if (range === "24h") {
      start.setMinutes(0, 0, 0);
      return start.getTime() - back * 60 * 60 * 1000;
    }
    // By calendar day, since a day can be 23 or 25 hours long.
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - back);
    return start.getTime();
  });
}

/** The last period starting by `at`, or undefined before the first. `periods` are oldest first. */
function periodOf(periods: readonly number[], at: number): number | undefined {
  // From the newest, where most of the use is.
  for (let index = periods.length - 1; index >= 0; index--)
    if (periods[index]! <= at) return periods[index];
  return undefined;
}

/** What one response would cost at API prices. */
export function entryCost(entry: UsageEntry, price: Price): Cost {
  const prompt = entry.input + entry.cacheRead + entry.cacheWrite;
  const rates: Rates =
    price.tiers
      ?.filter(({ tier }) => prompt > tier.size)
      .sort((a, b) => b.tier.size - a.tier.size)[0] ?? price;
  const perToken = (entry.fast ? 2 : 1) / 1_000_000;
  const read = rates.cache_read ?? rates.input;
  const write = rates.cache_write ?? rates.input;
  // Models.dev lists the five-minute rate. Claude charges twice the input rate for an hour.
  const hourWrite = entry.hourCacheWrite * rates.input * 2;
  return {
    input: entry.input * rates.input * perToken,
    cacheRead: entry.cacheRead * read * perToken,
    cacheWrite: ((entry.cacheWrite - entry.hourCacheWrite) * write + hourWrite) * perToken,
    output: entry.output * rates.output * perToken,
    cacheSavings: entry.cacheRead * Math.max(0, rates.input - read) * perToken,
  };
}

const sessionKey = (provider: AgentProvider, session: string) => `${provider}\n${session}`;

/** The task each recorded session belongs to. `runs` are oldest first, and the newest run wins. */
export function sessionTasks(
  runs: readonly Pick<Run, "provider" | "sessionId" | "taskId">[],
  tasks: readonly Pick<Task, "id">[],
): Map<string, string> {
  const listed = new Set(tasks.map((task) => task.id));
  return new Map(
    runs.flatMap(({ provider, sessionId, taskId }) =>
      sessionId && listed.has(taskId) ? [[sessionKey(provider, sessionId), taskId]] : [],
    ),
  );
}

const hourStart = (at: number) => new Date(at).setMinutes(0, 0, 0);

/** Totals responses by hour, session, and model, with what each would cost. */
export function hourlyUsage(
  entries: readonly UsageEntry[],
  findPrice: (vendor: string, model: string) => Price | null,
): HourUsage[] {
  const hours = new Map<string, HourUsage>();
  for (const entry of entries) {
    const { provider, session, vendor, model } = entry;
    const { input, cacheRead, cacheWrite, output } = entry;
    if (input + cacheRead + cacheWrite + output === 0) continue;
    const hour = hourStart(entry.at);
    const price = findPrice(vendor, model);
    addUsage(hours, [hour, provider, session, vendor, model].join("\n"), {
      hour,
      provider,
      session,
      vendor,
      model,
      tokens: { input, cacheRead, cacheWrite, output },
      cost: price && entryCost(entry, price),
    });
  }
  return [...hours.values()];
}

/** Adds usage to the total under a key. Usage without a known price has no part in the cost. */
function addUsage<T extends Pick<HourUsage, "tokens" | "cost">>(
  totals: Map<string, T>,
  key: string,
  usage: T,
): void {
  const total = totals.get(key);
  if (!total) {
    totals.set(key, {
      ...usage,
      tokens: { ...usage.tokens },
      cost: usage.cost && { ...usage.cost },
    });
    return;
  }
  const { tokens, cost } = usage;
  total.tokens.input += tokens.input;
  total.tokens.cacheRead += tokens.cacheRead;
  total.tokens.cacheWrite += tokens.cacheWrite;
  total.tokens.output += tokens.output;
  if (total.cost && cost) {
    total.cost.input += cost.input;
    total.cost.cacheRead += cost.cacheRead;
    total.cost.cacheWrite += cost.cacheWrite;
    total.cost.output += cost.output;
    total.cost.cacheSavings += cost.cacheSavings;
  }
}

export interface UsageReports {
  report: (input: { range: UsageRange }) => Promise<UsageReport>;
  /** Saves what agents have logged since the last time, before they delete it. */
  save: () => Promise<void>;
}

export function createUsageReports(
  prices: ModelPrices,
  readTasks: () => Map<string, string>,
  history: UsageHistory,
  readSessions: (since: number) => Promise<SessionUsage> = createSessionReader(),
  now: () => number = Date.now,
): UsageReports {
  /** Usage from the logs and from what was saved. `since` must start an hour. */
  async function load(since: number) {
    const [{ entries, unreadable }, lookup] = await Promise.all([
      readSessions(since),
      prices.get(),
    ]);
    return { ...history.merge(hourlyUsage(entries, lookup.find), since), unreadable, lookup };
  }

  return {
    async report({ range }) {
      const checkedAt = now();
      const periods = usagePeriods(range, checkedAt);
      const { rows, unreadable, lookup } = await load(periods[0]!);
      const tasks = readTasks();
      const sessions = new Map<AgentProvider, Set<string>>();
      const usage = new Map<string, UsageReport["usage"][number]>();
      for (const { hour, provider, session, vendor, model, tokens, cost } of rows) {
        const period = periodOf(periods, hour);
        if (period === undefined) continue;
        const ids = sessions.get(provider) ?? new Set();
        sessions.set(provider, ids.add(session));
        const taskId = tasks.get(sessionKey(provider, session)) ?? null;
        // OpenCode can run one model through several vendors, whose prices differ.
        const key = [period, provider, vendor, model, taskId].join("\n");
        addUsage(usage, key, { period, provider, model, taskId, tokens, cost });
      }
      return {
        range,
        checkedAt,
        periods,
        sessions: [...sessions].map(([provider, ids]) => ({ provider, count: ids.size })),
        usage: [...usage.values()],
        unreadable,
        prices: { source: lookup.source, updatedAt: lookup.updatedAt },
      };
    },
    async save() {
      const through = hourStart(now());
      const since = history.savedThrough() ?? usagePeriods("1y", through)[0]!;
      const { saved, unreadable } = await load(since);
      // Otherwise the next save starts from the same hour, so nothing is skipped.
      if (saved && unreadable.length === 0) history.setSavedThrough(through);
    },
  };
}
