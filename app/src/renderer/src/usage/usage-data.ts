import type { operations } from "#api";
import type { AgentProvider } from "#schema";
import type { z } from "zod";

export type UsageReport = z.infer<(typeof operations)["usage.report"]["output"]>;
export type UsageRange = UsageReport["range"];
export type UsageRow = UsageReport["usage"][number];
/** What bars, shares, and order go by. */
export type UsageMetric = "cost" | "tokens";

export interface UsageTotal {
  tokenCount: number;
  /** Input read from the cache, which costs far less. */
  cachedTokens: number;
  /** Null when none of the usage has a known price. */
  cost: number | null;
  /** Tokens left out of the cost because their model has no known price. */
  unpricedTokens: number;
}
export interface ModelUsage extends UsageTotal {
  key: string;
  provider: AgentProvider;
  model: string;
}
export interface TaskUsage extends UsageTotal {
  taskId: string;
  models: ModelUsage[];
}

export function sumUsage(rows: readonly UsageRow[]): UsageTotal {
  const total: UsageTotal = { tokenCount: 0, cachedTokens: 0, cost: null, unpricedTokens: 0 };
  for (const { tokens, cost } of rows) {
    const count = tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output;
    total.tokenCount += count;
    total.cachedTokens += tokens.cacheRead;
    if (cost)
      total.cost = (total.cost ?? 0) + cost.input + cost.cacheRead + cost.cacheWrite + cost.output;
    else total.unpricedTokens += count;
  }
  return total;
}

export const metricValue = (usage: UsageTotal, metric: UsageMetric): number =>
  metric === "tokens" ? usage.tokenCount : (usage.cost ?? 0);

/** Largest first, with unpriced usage ordered by its tokens. */
export const byMetric = (metric: UsageMetric) => (a: UsageTotal, b: UsageTotal) =>
  metricValue(b, metric) - metricValue(a, metric) || b.tokenCount - a.tokenCount;

export function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const members = groups.get(key);
    if (members) members.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export function usageByModel(rows: readonly UsageRow[], metric: UsageMetric): ModelUsage[] {
  return [...groupBy(rows, (row) => `${row.provider}:${row.model}`)]
    .map(([key, members]): ModelUsage => {
      const { provider, model } = members[0]!;
      return { ...sumUsage(members), key, provider, model };
    })
    .sort(byMetric(metric));
}

/** Usage of each task `isListed` knows, and of everything else together. */
export function usageByTask(
  rows: readonly UsageRow[],
  metric: UsageMetric,
  isListed: (taskId: string) => boolean,
): { tasks: TaskUsage[]; unlinked: UsageTotal } {
  const groups = groupBy(rows, ({ taskId }) => (taskId && isListed(taskId) ? taskId : null));
  const unlinked = sumUsage(groups.get(null) ?? []);
  const tasks = [...groups]
    .flatMap(([taskId, members]) =>
      taskId ? [{ ...sumUsage(members), taskId, models: usageByModel(members, metric) }] : [],
    )
    .sort(byMetric(metric));
  return { tasks, unlinked };
}

/** The fewest of the largest values that reach half of the whole, or null if they never do. */
export function largestHalf(
  values: readonly number[],
  whole: number,
): { count: number; sum: number } | null {
  let sum = 0;
  for (const [index, value] of values.entries()) {
    sum += value;
    if (whole > 0 && sum >= whole / 2) return { count: index + 1, sum };
  }
  return null;
}

/** Use in one of a report's periods: an hour or a day. */
export interface PeriodUsage extends UsageTotal {
  start: number;
}

/** One agent's use in each of a report's periods, oldest first. */
export function usageByPeriod(report: UsageReport | null, provider: AgentProvider): PeriodUsage[] {
  if (!report) return [];
  const rows = groupBy(
    report.usage.filter((row) => row.provider === provider),
    (row) => row.period,
  );
  return report.periods.map((start) => ({ start, ...sumUsage(rows.get(start) ?? []) }));
}

/**
 * How use built up from `startsAt` to `now`, ending at `usedPercent`. Limits report only the
 * current share, so each period's part of the use gives the line its shape. A period that the
 * start falls in counts by the time after it. Null when no use was recorded.
 */
export function usageCurve(
  periods: readonly { start: number; value: number }[],
  startsAt: number,
  now: number,
  usedPercent: number,
): { at: number; percent: number }[] | null {
  const parts = periods.flatMap(({ start, value }, index) => {
    const end = Math.min(periods[index + 1]?.start ?? now, now);
    const from = Math.max(start, startsAt);
    return end > from ? [{ at: end, value: (value * (end - from)) / (end - start) }] : [];
  });
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (total === 0) return null;
  let sum = 0;
  return [
    { at: startsAt, percent: 0 },
    ...parts.map(({ at, value }) => {
      sum += value;
      return { at, percent: (sum / total) * usedPercent };
    }),
  ];
}

/** The start of each of the last `count` local days, ending with today. */
export function pastDays(count: number, now: number): number[] {
  return Array.from({ length: count }, (_, index) => {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    // By calendar day, since a day can be 23 or 25 hours long.
    day.setDate(day.getDate() - (count - 1 - index));
    return day.getTime();
  });
}

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: 3,
});
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export const formatTokens = (value: number): string => compact.format(value);
export function formatCost(value: number | null): string {
  if (value === null) return "—";
  return value > 0 && value < 0.01 ? "<$0.01" : dollars.format(value);
}
export const formatUsage = (usage: UsageTotal, metric: UsageMetric): string =>
  metric === "tokens" ? formatTokens(usage.tokenCount) : formatCost(usage.cost);

export function formatShare(value: number, whole: number): string {
  const share = whole > 0 ? (value / whole) * 100 : 0;
  return share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`;
}

export const formatDay = (day: number): string =>
  new Date(day).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

/** An hour as "Fri 11 AM–12 PM". */
export function formatHour(hour: number): string {
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric" });
  const day = new Date(hour).toLocaleDateString([], { weekday: "short" });
  return `${day} ${time(hour)}–${time(hour + 60 * 60 * 1000)}`;
}
