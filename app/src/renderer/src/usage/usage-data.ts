import type { operations } from "#api";
import type { AgentProvider } from "#schema";
import type { z } from "zod";

export type UsageReport = z.infer<(typeof operations)["usage.report"]["output"]>;
export type UsageRange = UsageReport["range"];
/** What the chart, shares, and order go by. */
export type UsageMetric = "cost" | "tokens";

export const usageTypes = ["input", "cacheRead", "cacheWrite", "output"] as const;
export type UsageType = (typeof usageTypes)[number];
type ByType = Record<UsageType, number>;

export interface UsageTotal {
  /** Tokens of each type, and in all. */
  tokens: ByType;
  tokenCount: number;
  /** Null when none of the usage has a known price. */
  cost: ByType | null;
  costTotal: number | null;
  cacheSavings: number;
  /** Tokens left out of the cost because their model has no known price. */
  unpricedTokens: number;
}

export interface UsageGroup extends UsageTotal {
  key: string;
}
export interface ProviderUsage extends UsageGroup {
  provider: AgentProvider;
  sessions: number;
  /** The metric in each of the report's periods. */
  series: number[];
}
export interface ModelUsage extends UsageGroup {
  provider: AgentProvider;
  model: string;
}
export interface PeriodUsage extends UsageGroup {
  period: number;
}

type Row = UsageReport["usage"][number];
const sum = (values: ByType) => usageTypes.reduce((total, type) => total + values[type], 0);
const noUsage = (): ByType => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });

function total(rows: readonly Row[]): UsageTotal {
  const tokens = noUsage();
  const cost = noUsage();
  let priced = false;
  let cacheSavings = 0;
  let unpricedTokens = 0;
  for (const row of rows) {
    for (const type of usageTypes) {
      tokens[type] += row.tokens[type];
      cost[type] += row.cost?.[type] ?? 0;
    }
    if (row.cost) {
      priced = true;
      cacheSavings += row.cost.cacheSavings;
    } else unpricedTokens += sum(row.tokens);
  }
  return {
    tokens,
    tokenCount: sum(tokens),
    cost: priced ? cost : null,
    costTotal: priced ? sum(cost) : null,
    cacheSavings,
    unpricedTokens,
  };
}

export const metricValue = (usage: UsageTotal, metric: UsageMetric): number =>
  metric === "tokens" ? usage.tokenCount : (usage.costTotal ?? 0);

function group<K>(rows: readonly Row[], keyOf: (row: Row) => K): Map<K, Row[]> {
  const groups = new Map<K, Row[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const members = groups.get(key);
    if (members) members.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/** Totals a report for one agent, or for all of them when `provider` is null. */
export function summarizeUsage(
  report: UsageReport,
  provider: AgentProvider | null,
  metric: UsageMetric,
) {
  const rows = report.usage.filter((row) => !provider || row.provider === provider);
  const largestFirst = (a: UsageTotal, b: UsageTotal) =>
    metricValue(b, metric) - metricValue(a, metric) || b.tokenCount - a.tokenCount;
  const sessionCounts = new Map(report.sessions.map((item) => [item.provider, item.count]));

  const providers = [...group(rows, (row) => row.provider)]
    .map(([key, members]): ProviderUsage => {
      const periods = group(members, (row) => row.period);
      return {
        ...total(members),
        key,
        provider: key,
        sessions: sessionCounts.get(key) ?? 0,
        series: report.periods.map((period) =>
          metricValue(total(periods.get(period) ?? []), metric),
        ),
      };
    })
    .sort(largestFirst);
  const models = [...group(rows, (row) => `${row.provider}:${row.model}`)]
    .map(([key, members]): ModelUsage => {
      const { provider, model } = members[0]!;
      return { ...total(members), key, provider, model };
    })
    .sort(largestFirst);
  const periods = [...group(rows, (row) => row.period)]
    .map(([period, members]): PeriodUsage => ({ ...total(members), key: String(period), period }))
    .sort((a, b) => b.period - a.period);
  return {
    total: total(rows),
    sessions: providers.reduce((count, item) => count + item.sessions, 0),
    providers,
    models,
    periods,
  };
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
export const formatMetric = (value: number, metric: UsageMetric): string =>
  metric === "tokens" ? formatTokens(value) : formatCost(value);

export function formatShare(value: number, whole: number): string {
  const share = whole > 0 ? (value / whole) * 100 : 0;
  return share > 0 && share < 0.1 ? "<0.1%" : `${share.toFixed(1)}%`;
}

export function formatPeriod(period: number, range: UsageRange, long = false): string {
  const date = new Date(period);
  if (range === "24h")
    return date.toLocaleString([], {
      ...(long ? { weekday: "short" } : {}),
      hour: "numeric",
      minute: "2-digit",
    });
  return date.toLocaleDateString([], {
    ...(long ? { weekday: "short" } : {}),
    month: "short",
    day: "numeric",
  });
}

/** Evenly spaced round values from zero to at least `max`. */
export function axisTicks(max: number): number[] {
  if (!(max > 0)) return [0];
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((unit) => unit * magnitude).find((value) => value >= rough)!;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => index * step);
}

/**
 * An SVG path through every point, curved but never past the values on either side, so a
 * quiet day is not drawn below zero. Uses monotone cubic interpolation (Fritsch–Carlson).
 */
export function smoothPath(points: readonly (readonly [x: number, y: number])[]): string {
  const [first] = points;
  if (!first) return "";
  const slopes = points.slice(1).map(([x, y], index) => {
    const [fromX, fromY] = points[index]!;
    return (y - fromY) / (x - fromX);
  });
  const tangents = points.map((_, index) => {
    const before = slopes[index - 1];
    const after = slopes[index];
    if (before === undefined || after === undefined) return before ?? after ?? 0;
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  const round = (value: number) => Number(value.toFixed(2));
  let path = `M${round(first[0])},${round(first[1])}`;
  for (let index = 1; index < points.length; index++) {
    const [fromX, fromY] = points[index - 1]!;
    const [x, y] = points[index]!;
    const third = (x - fromX) / 3;
    path += `C${round(fromX + third)},${round(fromY + tangents[index - 1]! * third)} ${round(x - third)},${round(y - tangents[index]! * third)} ${round(x)},${round(y)}`;
  }
  return path;
}
