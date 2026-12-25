import { operations } from "#api";
import { expect, test } from "vitest";

import type { Price } from "./prices.js";
import { createUsageReports, entryCost, sessionTasks, usagePeriods } from "./report.js";
import type { UsageEntry } from "./sessions.js";

const now = new Date(2026, 11, 23, 15, 40).getTime();
const million = 1_000_000;
const opus: Price = { input: 4, output: 20, cache_read: 0.2, cache_write: 5 };

let nextId = 0;
const entry = (fields: Partial<UsageEntry> = {}): UsageEntry => ({
  id: String(nextId++),
  provider: "claude",
  session: "session-1",
  at: now,
  model: "claude-opus-5-6",
  vendor: "anthropic",
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  hourCacheWrite: 0,
  output: 0,
  fast: false,
  ...fields,
});

test("divides a range into local days, or the past day into hours", () => {
  const days = usagePeriods("30d", now);
  expect(days).toHaveLength(30);
  expect(days[0]).toBe(new Date(2026, 10, 24).getTime());
  expect(days.at(-1)).toBe(new Date(2026, 11, 23).getTime());
  const hours = usagePeriods("24h", now);
  expect(hours).toHaveLength(24);
  expect(hours[0]).toBe(new Date(2026, 11, 22, 16).getTime());
  expect(hours.at(-1)).toBe(new Date(2026, 11, 23, 15).getTime());
});

test("prices each token type, hour-long cache writes, and fast mode", () => {
  const usage = entry({
    input: million,
    cacheRead: million,
    cacheWrite: 2 * million,
    hourCacheWrite: million,
    output: million,
  });
  const cost = entryCost(usage, opus);
  expect(cost.input).toBeCloseTo(4);
  expect(cost.cacheRead).toBeCloseTo(0.2);
  expect(cost.cacheWrite).toBeCloseTo(5 + 8);
  expect(cost.output).toBeCloseTo(20);
  expect(cost.cacheSavings).toBeCloseTo(3.8);
  expect(entryCost({ ...usage, fast: true }, opus).output).toBeCloseTo(40);
});

test("charges long-prompt rates by the size of the whole prompt", () => {
  const price: Price = {
    ...opus,
    tiers: [{ input: 8, output: 30, cache_read: 0.4, tier: { type: "context", size: 1000 } }],
  };
  const output = million;
  expect(entryCost(entry({ input: 500, cacheRead: 500, output }), price).output).toBeCloseTo(20);
  expect(entryCost(entry({ input: 500, cacheRead: 501, output }), price).output).toBeCloseTo(30);
});

test("links a session to the newest listed task that ran it", () => {
  const run = (taskId: string, sessionId: string | null) => ({
    provider: "claude" as const,
    taskId,
    sessionId,
  });
  const links = sessionTasks(
    [run("old", "shared"), run("new", "shared"), run("archived", "gone"), run("new", null)],
    [{ id: "old" }, { id: "new" }],
  );
  expect([...links.values()]).toEqual(["new"]);
});

test("totals usage by period, agent, model, and task, keeping unpriced models", async () => {
  const taskId = "01900000-0000-7000-8000-000000000001";
  const yesterday = new Date(2026, 11, 22, 23, 59).getTime();
  const reports = createUsageReports(
    {
      get: async () => ({
        source: "bundled",
        updatedAt: 1,
        find: (_vendor, model) => (model === "claude-opus-5-6" ? opus : null),
      }),
    },
    () => sessionTasks([{ provider: "claude", sessionId: "session-3", taskId }], [{ id: taskId }]),
    async () => ({
      entries: [
        entry({ output: million }),
        entry({ output: million, session: "session-2" }),
        entry({ output: 7, session: "session-3" }),
        entry({ output: 5, at: yesterday }),
        // Another agent's session with the same ID is not the task's.
        entry({
          provider: "codex",
          vendor: "openai",
          model: "codex-auto-review",
          input: 9,
          session: "session-3",
        }),
        entry({ session: "empty" }),
      ],
      unreadable: ["opencode"],
    }),
    () => now,
  );
  const report = await reports.report({ range: "7d" });
  expect(operations["usage.report"].output.parse(report)).toEqual(report);
  expect(report.sessions).toEqual([
    { provider: "claude", count: 3 },
    { provider: "codex", count: 1 },
  ]);
  const today = new Date(2026, 11, 23).getTime();
  expect(report.usage).toHaveLength(4);
  expect(report.usage[0]).toMatchObject({
    period: today,
    taskId: null,
    tokens: { output: 2 * million },
    cost: { output: 40 },
  });
  expect(report.usage[1]).toMatchObject({ period: today, taskId, tokens: { output: 7 } });
  expect(report.usage[2]).toMatchObject({ period: new Date(2026, 11, 22).getTime() });
  expect(report.usage[3]).toMatchObject({ model: "codex-auto-review", taskId: null, cost: null });
  expect(report.unreadable).toEqual(["opencode"]);
});
