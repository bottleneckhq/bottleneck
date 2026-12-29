import type { operations } from "#api";
import type { AgentProvider } from "#schema";
import type { z } from "zod";

export type UsageReport = z.infer<(typeof operations)["usage.report"]["output"]>;
export type UsageRange = UsageReport["range"];
export type UsageRow = UsageReport["usage"][number];
/** What bars, shares, and order go by. */
export type UsageMetric = "cost" | "tokens";
/** Each range as it reads after "past". */
export const rangeNames: Record<UsageRange, string> = {
  "24h": "24 hours",
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
  "1y": "year",
};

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

/** Use in each of a report's periods, oldest first: one agent's, or every agent's together. */
export function usageByPeriod(report: UsageReport | null, provider?: AgentProvider): PeriodUsage[] {
  if (!report) return [];
  const rows = groupBy(
    provider ? report.usage.filter((row) => row.provider === provider) : report.usage,
    (row) => row.period,
  );
  return report.periods.map((start) => ({ start, ...sumUsage(rows.get(start) ?? []) }));
}

/** Cost, unless nothing has a known price, when tokens can still be compared. */
export const pricedMetric = (usage: readonly UsageTotal[]): UsageMetric =>
  usage.some(({ cost }) => cost) ? "cost" : "tokens";

/** The lowest round number a chart's scale can end at. */
export function scaleTop(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return ([1, 1.5, 2, 3, 4, 5, 6, 8].find((step) => step * power >= value) ?? 10) * power;
}

/**
 * A shade from 1 to 4 for each period with use, and 0 for none. Shades go by rank among the
 * periods with use, so one very busy day doesn't make every other day look the same.
 */
export function usageLevels(periods: readonly UsageTotal[], metric: UsageMetric): number[] {
  const values = periods
    .filter(({ tokenCount }) => tokenCount > 0)
    .map((period) => metricValue(period, metric))
    .sort((a, b) => a - b);
  return periods.map((period) => {
    if (period.tokenCount === 0) return 0;
    const rank = values.lastIndexOf(metricValue(period, metric)) + 1;
    return Math.ceil((rank / values.length) * 4);
  });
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
