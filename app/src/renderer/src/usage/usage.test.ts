import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import {
  axisTicks,
  formatCost,
  formatShare,
  formatTokens,
  smoothPath,
  summarizeUsage,
  type UsageReport,
} from "./usage-data";
import { UsageDetails } from "./UsageDialog";

vi.mock("../api", () => ({ api: { call: vi.fn() } }));

const days = [21, 22, 23].map((day) => new Date(2026, 11, day).getTime());
const row = (
  period: number,
  provider: "claude" | "codex",
  model: string,
  output: number,
  cost: number | null,
): UsageReport["usage"][number] => ({
  period,
  provider,
  model,
  tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output },
  cost:
    cost === null ? null : { input: 0, cacheRead: 0, cacheWrite: 0, output: cost, cacheSavings: 1 },
});
const report: UsageReport = {
  range: "7d",
  checkedAt: 1,
  periods: days,
  sessions: [
    { provider: "claude", count: 1 },
    { provider: "codex", count: 4 },
  ],
  usage: [
    row(days[0]!, "claude", "claude-opus-5-6", 100, 30),
    row(days[2]!, "claude", "claude-opus-5-6", 100, 45),
    row(days[2]!, "codex", "gpt-6.2-sol", 700, 25),
    row(days[2]!, "codex", "codex-auto-review", 100, null),
  ],
  unreadable: [],
  prices: { source: "models.dev", updatedAt: 1 },
};

test("orders agents and models by the metric shown and fills quiet days with zero", () => {
  const cost = summarizeUsage(report, null, "cost");
  expect(cost.total).toMatchObject({ costTotal: 100, tokenCount: 1000, unpricedTokens: 100 });
  expect(cost.sessions).toBe(5);
  expect(cost.providers.map(({ provider, series }) => [provider, series])).toEqual([
    ["claude", [30, 0, 45]],
    ["codex", [0, 0, 25]],
  ]);
  const tokens = summarizeUsage(report, null, "tokens");
  expect(tokens.providers.map(({ provider }) => provider)).toEqual(["codex", "claude"]);
  expect(tokens.models.map(({ model }) => model)[0]).toBe("gpt-6.2-sol");
  expect(tokens.periods.map(({ period }) => period)).toEqual([days[2], days[0]]);
});

test("limits every figure to the chosen agent", () => {
  const { total, sessions, models } = summarizeUsage(report, "codex", "cost");
  expect(total.costTotal).toBe(25);
  expect(sessions).toBe(4);
  expect(models.map(({ model, costTotal }) => [model, costTotal])).toEqual([
    ["gpt-6.2-sol", 25],
    ["codex-auto-review", null],
  ]);
});

test("formats figures compactly without rounding small ones to nothing", () => {
  expect([506_123_456, 9_850_000, 628_421, 12].map(formatTokens)).toEqual([
    "506M",
    "9.85M",
    "628K",
    "12",
  ]);
  expect([1422.894, 0.002, 0, null].map(formatCost)).toEqual(["$1,422.89", "<$0.01", "$0.00", "—"]);
  expect([formatShare(1, 5000), formatShare(3, 4), formatShare(0, 0)]).toEqual([
    "<0.1%",
    "75.0%",
    "0.0%",
  ]);
});

test("picks round axis values that cover the data", () => {
  expect(axisTicks(55)).toEqual([0, 20, 40, 60]);
  expect(axisTicks(0)).toEqual([0]);
  expect(axisTicks(0.03).at(-1)).toBeGreaterThanOrEqual(0.03);
});

test("curves between points without passing them", () => {
  const path = smoothPath([
    [0, 200],
    [10, 200],
    [20, 0],
    [30, 200],
  ]);
  // Flat stretches and peaks have level tangents, so control points stay within the data.
  const ys = [...path.matchAll(/,(-?[\d.]+)/g)].map((match) => Number(match[1]));
  expect(Math.min(...ys)).toBe(0);
  expect(Math.max(...ys)).toBe(200);
  expect(smoothPath([])).toBe("");
});

test("shows totals, agents, and what the estimate leaves out", () => {
  const render = (value: UsageReport, provider: "codex" | "opencode" | null = null) =>
    renderToStaticMarkup(
      createElement(UsageDetails, { report: value, provider, metric: "cost" }),
    ).replace(/<[^>]+>/g, " ");
  const text = render(report);
  expect(text).toContain("$100.00");
  expect(text).toContain("5 sessions");
  expect(text).toContain("75.0% of cost");
  expect(text).toContain("100 tokens have no known price");
  expect(render(report, "opencode")).toContain("No usage recorded");
  expect(render({ ...report, unreadable: ["opencode"] })).toContain("Could not read OpenCode");
});
