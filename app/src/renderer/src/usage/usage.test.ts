import type { Project, Task } from "#schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import {
  formatCost,
  formatShare,
  formatTokens,
  largestHalf,
  scaleTop,
  sumUsage,
  usageByModel,
  usageByTask,
  usageCurve,
  usageLevels,
  type UsageReport,
} from "./usage-data";
import { GlanceLimit } from "./UsageGlance";
import { agentLimits } from "./usage-limits";
import { UsageCycle } from "./UsageCycle";
import { UsageLimits } from "./UsageLimits";
import { UsageValue } from "./UsageValue";
import { sortTasks, UsageWork } from "./UsageWork";

vi.mock("../api", () => ({ api: { call: vi.fn() } }));

const now = new Date(2026, 11, 23, 12).getTime();
/** The start of each of the last `count` days, ending with today. */
const pastDays = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(2026, 11, 23 - (count - 1 - index)).getTime(),
  );
const days = pastDays(3);
const row = (
  period: number,
  provider: "claude" | "codex",
  model: string,
  output: number,
  cost: number | null,
  taskId: string | null = null,
): UsageReport["usage"][number] => ({
  period,
  provider,
  model,
  taskId,
  tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output },
  cost:
    cost === null ? null : { input: 0, cacheRead: 0, cacheWrite: 0, output: cost, cacheSavings: 1 },
});
const report: UsageReport = {
  range: "30d",
  checkedAt: now,
  periods: days,
  sessions: [
    { provider: "claude", count: 1 },
    { provider: "codex", count: 4 },
  ],
  usage: [
    row(days[0]!, "claude", "claude-opus-5-6", 100, 30, "one"),
    row(days[2]!, "claude", "claude-opus-5-6", 100, 45, "two"),
    row(days[2]!, "codex", "gpt-6.2-sol", 700, 10, "one"),
    row(days[2]!, "codex", "codex-auto-review", 100, null, "archived"),
    row(days[2]!, "codex", "gpt-6.2-sol", 100, 15),
  ],
  unreadable: [],
  prices: { source: "models.dev", updatedAt: 1 },
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("totals usage and keeps unpriced tokens out of the cost", () => {
  expect(sumUsage(report.usage)).toMatchObject({
    cost: 100,
    tokenCount: 1100,
    unpricedTokens: 100,
  });
  expect(sumUsage([report.usage[3]!]).cost).toBeNull();
  expect(usageByModel(report.usage, "cost").map(({ model }) => model)).toEqual([
    "claude-opus-5-6",
    "gpt-6.2-sol",
    "codex-auto-review",
  ]);
  expect(usageByModel(report.usage, "tokens")[0]!.model).toBe("gpt-6.2-sol");
});

test("groups usage by listed task and keeps the rest together", () => {
  const { tasks, unlinked } = usageByTask(report.usage, "cost", (id) => id !== "archived");
  expect(tasks.map(({ taskId, cost }) => [taskId, cost])).toEqual([
    ["two", 45],
    ["one", 40],
  ]);
  expect(tasks[1]!.models.map(({ provider }) => provider)).toEqual(["claude", "codex"]);
  expect(unlinked).toMatchObject({ cost: 15, tokenCount: 200 });
});

test("finds the fewest tasks that reach half of the whole", () => {
  expect(largestHalf([45, 40, 5], 100)).toEqual({ count: 2, sum: 85 });
  expect(largestHalf([20, 10], 100)).toBeNull();
  expect(largestHalf([0], 0)).toBeNull();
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
    "<1%",
    "75%",
    "0%",
  ]);
});

test("shows each task's use, and names what has no task", () => {
  const task = (id: string, title: string, projectId: string) =>
    ({ id, title, projectId, status: "done" }) as Task;
  const render = (usage: UsageReport["usage"]) =>
    text(
      renderToStaticMarkup(
        createElement(UsageWork, {
          report: { ...report, usage },
          tasks: [task("one", "Fix the parser", "a"), task("two", "Add search", "b")],
          projects: [
            { id: "a", name: "Alpha" },
            { id: "b", name: "Beta" },
          ] as Project[],
          onOpenTask: () => {},
        }),
      ),
    );
  const html = render(report.usage);
  expect(html).toContain("used $100.00 . The top 2 tasks made up 85% of it.");
  expect(html.indexOf("Add search")).toBeLessThan(html.indexOf("Fix the parser"));
  expect(html).toMatch(/Sessions with no task .*\$15\.00/);
  expect(render(report.usage.slice(3))).toContain("Tasks on your board made up 0% of it.");
  expect(render([])).toContain("No usage recorded");
});

test("sorts tasks by any column, keeping ties in order", () => {
  const usage = (title: string, project: string, status: Task["status"], cost: number | null) => ({
    taskId: title,
    models: [],
    task: { title, status },
    project,
    cost,
    tokenCount: 10,
    cachedTokens: 0,
    unpricedTokens: 0,
  });
  const rows = [
    usage("B", "x", "done", 5),
    usage("a", "y", "draft", 3),
    usage("C", "x", "working", null),
  ];
  const order = (column: Parameters<typeof sortTasks>[1]["column"], descending: boolean) =>
    sortTasks(rows, { column, descending })
      .map(({ taskId }) => taskId)
      .join("");
  expect(order("task", false)).toBe("aBC");
  expect(order("task", true)).toBe("CBa");
  expect(order("project", false)).toBe("BCa");
  expect(order("project", true)).toBe("aBC");
  expect(order("status", false)).toBe("aCB");
  expect(order("cost", true)).toBe("BaC");
  expect(order("cost", false)).toBe("CaB");
  expect(order("tokens", true)).toBe("BaC");
});

test("charts each limit cycle, selected agent first, and names agents without one", () => {
  const html = text(
    renderToStaticMarkup(
      createElement(UsageLimits, {
        selected: "antigravity",
        report,
        hours: null,
        limitReports: {
          grok: "failed",
          codex: {
            provider: "codex",
            checkedAt: now,
            observedAt: now,
            primary: { usedPercent: 80, resetsAt: now + 2 * 60 * 60 * 1000 },
            weekly: { usedPercent: 10, resetsAt: now + 3 * 24 * 60 * 60 * 1000 },
            detail: "",
          },
          antigravity: {
            provider: "antigravity",
            checkedAt: now,
            observedAt: now,
            primary: null,
            weekly: { usedPercent: 80, resetsAt: now + 3 * 24 * 60 * 60 * 1000 },
            detail: "",
          },
        },
        now,
      }),
    ),
  );
  expect(html).toMatch(/^ Antigravity Week runs out/);
  expect(html).toContain("Week 20% left resets");
  // The five-hour limit has its own chart, before the weekly one.
  expect(html).toMatch(/Codex 5h runs out .* 5h 20% left resets .* Week 90% left resets/);
  expect(html).toContain("No logs here, so the line is an average");
  expect(html).toContain("No current limit from Grok");
  expect(html).toContain("Checking Claude, OpenCode…");
  expect(html).toContain("Used this week by gpt-6.2-sol 100% codex-auto-review 0%");
});

test("gives each limit a line whose bar matches what is left", () => {
  const hour = 60 * 60 * 1000;
  const limit = agentLimits(
    {
      provider: "claude",
      checkedAt: now,
      observedAt: now,
      primary: { usedPercent: 80, resetsAt: now + 2 * hour },
      weekly: { usedPercent: 37, resetsAt: now + 100 * hour },
      detail: "",
    },
    now,
  )!;
  const html = renderToStaticMarkup(createElement(GlanceLimit, { limit, now }));
  expect(text(html)).toMatch(/5h 20% left resets .* Week 63% left resets .* 5h runs out .* pace/);
  expect(html.match(/width:\d+%/g)).toEqual(["width:20%", "width:63%"]);
  expect(html).toContain('aria-valuenow="20"');
});

test("shapes the line by each day's use and ends it at the reported share", () => {
  const day = 24 * 60 * 60 * 1000;
  const values = [40, 0, 30].map((value, index) => ({ start: index * day, value }));
  // The cycle starts halfway through the first day, so half of that day counts.
  expect(usageCurve(values, day / 2, 2.5 * day, 50)).toEqual([
    { at: day / 2, percent: 0 },
    { at: day, percent: 20 },
    { at: 2 * day, percent: 20 },
    { at: 2.5 * day, percent: 50 },
  ]);
  expect(usageCurve(values, day, 2 * day, 50)).toBeNull();
});

test("shapes a five-hour limit by the hour", () => {
  const hour = 60 * 60 * 1000;
  const html = renderToStaticMarkup(
    createElement(UsageCycle, {
      provider: "claude",
      window: {
        kind: "session",
        usedPercent: 80,
        startsAt: now - 2 * hour,
        resetsAt: now + 3 * hour,
        runsOutAt: null,
      },
      periods: [30, 10].map((cost, index) => ({
        start: now - (2 - index) * hour,
        cost,
        tokenCount: cost,
        unpricedTokens: 0,
        cachedTokens: 0,
      })),
      now,
      chosen: now - hour,
      onChoose: () => {},
    }),
  );
  expect(html).toContain("Claude: show one hour");
  // Three quarters of the use was in the first hour.
  expect(html).toContain("$30.00, 40% left at the end");
  expect(html).toContain("$10.00, 20% left now");
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
});

test("runs a limit down from full", () => {
  const day = 24 * 60 * 60 * 1000;
  const html = renderToStaticMarkup(
    createElement(UsageCycle, {
      provider: "claude",
      window: {
        kind: "week",
        usedPercent: 80,
        startsAt: now - 4 * day,
        resetsAt: now + 3 * day,
        runsOutAt: now + day,
      },
      periods: [],
      now,
      chosen: null,
      onChoose: () => {},
    }),
  );
  // In the drawing, 0 is the top and 100 the bottom.
  expect(html).toMatch(/d="M0,0L571\.\d+,80"/);
  expect(html).toMatch(/d="M571\.\d+,80L714\.\d+,100"/);
});

test("totals the cost by model and kind of token, averaged over days with use", () => {
  const html = text(renderToStaticMarkup(createElement(UsageValue, { report })));
  expect(html).toContain("$100.00 at API prices, past 30 days");
  // Two of the three days have use.
  expect(html).toContain("Average active day $50.00");
  expect(html).toContain("Saved by caching $4.00");
  expect(html).toMatch(/By model claude-opus-5-6 .* \$75\.00 gpt-6\.2-sol .* \$25\.00/);
  expect(html).toContain("Output $100.00");
  const empty = renderToStaticMarkup(
    createElement(UsageValue, { report: { ...report, usage: [] } }),
  );
  expect(text(empty)).toContain("No usage recorded");
});

test("shows tokens when no model has a known price", () => {
  const usage = [row(days[2]!, "codex", "codex-auto-review", 100, null)];
  const html = text(
    renderToStaticMarkup(createElement(UsageValue, { report: { ...report, usage } })),
  );
  expect(html).toContain("100 tokens, past 30 days");
  expect(html).not.toContain("By kind of token");
});

test("lays a year out by week, with a square for each day", () => {
  const periods = pastDays(365);
  const html = renderToStaticMarkup(
    createElement(UsageValue, { report: { ...report, range: "1y", periods } }),
  );
  expect(html).toContain("repeat(53, minmax(0, 1fr))");
  expect(html.match(/aria-pressed/g)).toHaveLength(365);
  // One Tab stop: today, a Wednesday, in the last week.
  expect(html.match(/tabindex="0"/g)).toHaveLength(1);
  expect(html).toMatch(/grid-row:5;grid-column:54"[^>]*Dec 23, 2026: \$70\.00, 1K tokens"/);
  expect(html).toMatch(/Dec 22, 2026: No usage"/);
});

test("shades days by rank, so one busy day does not hide the rest", () => {
  const day = (cost: number | null, tokenCount = 1) => ({
    cost,
    tokenCount,
    cachedTokens: 0,
    unpricedTokens: 0,
  });
  expect(usageLevels([day(1), day(2), day(null, 0), day(3), day(500)], "cost")).toEqual([
    1, 2, 0, 3, 4,
  ]);
  // Use without a known price is still use.
  expect(usageLevels([day(null), day(5)], "cost")).toEqual([2, 4]);
  expect(usageLevels([day(null, 0)], "cost")).toEqual([0]);
});

test("ends a chart's scale at a round number", () => {
  expect([0, 0.8, 1, 1.2, 218, 9_100_000].map(scaleTop)).toEqual([1, 0.8, 1, 1.5, 300, 10_000_000]);
});
