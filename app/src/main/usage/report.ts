import type { operations } from "#api";
import type { AgentProvider, Run, Task } from "#schema";
import type { z } from "zod";

import type { ModelPrices, Price, Rates } from "./prices.js";
import { createSessionReader, type SessionUsage, type UsageEntry } from "./sessions.js";

type UsageReport = z.infer<(typeof operations)["usage.report"]["output"]>;
type UsageRange = UsageReport["range"];
type Cost = NonNullable<UsageReport["usage"][number]["cost"]>;

const rangeDays = { "7d": 7, "30d": 30, "90d": 90 };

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

export interface UsageReports {
  report: (input: { range: UsageRange }) => Promise<UsageReport>;
}

export function createUsageReports(
  prices: ModelPrices,
  readTasks: () => Map<string, string>,
  readSessions: (since: number) => Promise<SessionUsage> = createSessionReader(),
  now: () => number = Date.now,
): UsageReports {
  return {
    async report({ range }) {
      const checkedAt = now();
      const periods = usagePeriods(range, checkedAt);
      const [{ entries, unreadable }, lookup] = await Promise.all([
        readSessions(periods[0]!),
        prices.get(),
      ]);
      const tasks = readTasks();
      const sessions = new Map<AgentProvider, Set<string>>();
      const usage = new Map<string, UsageReport["usage"][number]>();
      for (const entry of entries) {
        const { provider, model } = entry;
        const tokens = entry.input + entry.cacheRead + entry.cacheWrite + entry.output;
        const period = periods.filter((start) => start <= entry.at).at(-1);
        if (period === undefined || tokens === 0) continue;
        const ids = sessions.get(provider) ?? new Set();
        sessions.set(provider, ids.add(entry.session));

        const price = lookup.find(entry.vendor, model);
        const cost = price && entryCost(entry, price);
        const taskId = tasks.get(sessionKey(provider, entry.session)) ?? null;
        // OpenCode can run one model through several vendors, whose prices differ.
        const key = [period, provider, entry.vendor, model, taskId].join("\n");
        const total = usage.get(key);
        if (!total) {
          const { input, cacheRead, cacheWrite, output } = entry;
          usage.set(key, {
            period,
            provider,
            model,
            taskId,
            tokens: { input, cacheRead, cacheWrite, output },
            cost,
          });
          continue;
        }
        total.tokens.input += entry.input;
        total.tokens.cacheRead += entry.cacheRead;
        total.tokens.cacheWrite += entry.cacheWrite;
        total.tokens.output += entry.output;
        if (total.cost && cost) {
          total.cost.input += cost.input;
          total.cost.cacheRead += cost.cacheRead;
          total.cost.cacheWrite += cost.cacheWrite;
          total.cost.output += cost.output;
          total.cost.cacheSavings += cost.cacheSavings;
        }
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
  };
}
