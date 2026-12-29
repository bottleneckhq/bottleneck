import { operations } from "#api";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createUsageHistory } from "./history.js";
import type { Price } from "./prices.js";
import { createUsageReports, entryCost, sessionTasks, usagePeriods } from "./report.js";
import type { SessionUsage, UsageEntry } from "./sessions.js";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, migrations);
});
afterEach(() => db.close());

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
  const year = usagePeriods("1y", now);
  expect(year).toHaveLength(365);
  expect(year[0]).toBe(new Date(2025, 11, 24).getTime());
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
    createUsageHistory(db, "device"),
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

/** Reports over logs that a test can change, as agents do. */
function setup(entries: UsageEntry[]) {
  const logs: SessionUsage = { entries, unreadable: [] };
  const price = { current: opus as Price | null };
  const clock = { now };
  const read = vi.fn(async (since: number) => ({
    ...logs,
    entries: logs.entries.filter(({ at }) => at >= since),
  }));
  const reports = createUsageReports(
    { get: async () => ({ source: "bundled", updatedAt: 1, find: () => price.current }) },
    () => new Map(),
    createUsageHistory(db, "device"),
    read,
    () => clock.now,
  );
  const output = async (range: "24h" | "7d" | "1y" = "1y") =>
    (await reports.report({ range })).usage.reduce((sum, { tokens }) => sum + tokens.output, 0);
  return { logs, price, clock, read, reports, output };
}
const hour = 60 * 60 * 1000;

test("keeps usage after an agent deletes its logs", async () => {
  const { logs, reports, output } = setup([
    entry({ output: million, at: now - 40 * 24 * hour }),
    entry({ output: 5 }),
  ]);
  const before = await reports.report({ range: "1y" });
  logs.entries = [];
  const after = await reports.report({ range: "1y" });
  expect(after.usage).toEqual(before.usage);
  expect(after.sessions).toEqual(before.sessions);
  // Only the part of the history in the range counts.
  expect(await output("7d")).toBe(5);
  // Another device's history is its own.
  expect(createUsageHistory(db, "other").merge([], 0).rows).toEqual([]);
});

test("does not count a response twice when one of an hour's logs is deleted", async () => {
  const first = entry({ output: 10, session: "first" });
  const other = entry({ output: 7, session: "other" });
  const { logs, output } = setup([first, other]);
  expect(await output()).toBe(17);
  // The first session's log is gone, but a later session that resumed it has a copy.
  logs.entries = [{ ...first, session: "resumed" }];
  expect(await output()).toBe(17);
  // More use in that hour is more than was saved, so the logs count again.
  logs.entries = [first, other, entry({ output: 4, session: "first" })];
  expect(await output()).toBe(21);
  logs.entries = [];
  expect(await output()).toBe(21);
});

test("prices saved usage once its price is known, and never loses it", async () => {
  const { logs, price, reports } = setup([entry({ output: million })]);
  const cost = async () => (await reports.report({ range: "7d" })).usage[0]!.cost?.output;
  price.current = null;
  expect(await cost()).toBeUndefined();
  price.current = opus;
  expect(await cost()).toBe(20);
  price.current = null;
  expect(await cost()).toBe(20);
  logs.entries = [];
  expect(await cost()).toBe(20);
});

test("saves a year at first, then only what is new, and skips nothing it could not read", async () => {
  const { logs, clock, read, reports, output } = setup([entry({ output: 3 })]);
  await reports.save();
  expect(read).toHaveBeenLastCalledWith(new Date(2025, 11, 24).getTime());

  clock.now += 2 * hour;
  logs.unreadable = ["codex"];
  await reports.save();
  const firstHour = new Date(2026, 11, 23, 15).getTime();
  expect(read).toHaveBeenLastCalledWith(firstHour);

  clock.now += 2 * hour;
  logs.unreadable = [];
  logs.entries.push(entry({ output: 4, at: now + hour }));
  await reports.save();
  // Codex could not be read last time, so that time is read again.
  expect(read).toHaveBeenLastCalledWith(firstHour);
  await reports.save();
  expect(read).toHaveBeenLastCalledWith(firstHour + 4 * hour);

  logs.entries = [];
  expect(await output()).toBe(7);
});

test("still reports usage when it cannot be saved", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { read, reports, output } = setup([entry({ output: 3 })]);
  db.exec("PRAGMA query_only = ON");
  expect(await output()).toBe(3);
  await reports.save();
  await reports.save();
  expect(error).toHaveBeenCalled();
  expect(read.mock.calls.at(-1)).toEqual(read.mock.calls.at(-2));
  error.mockRestore();
});
