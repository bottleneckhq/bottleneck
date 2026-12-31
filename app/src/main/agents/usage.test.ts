import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { operations } from "#api";
import { afterEach, expect, test, vi } from "vitest";

import {
  getAgentUsage,
  parseClaudeUsage,
  parseClaudeUsageReport,
  parseGrokUsage,
  readClaudeUsageReport,
  readGrokUsage,
} from "./usage.js";

const roots: string[] = [];
const now = Date.now();
const primary = { used_percent: 32, window_minutes: 300, resets_at: Math.floor(now / 1000) + 3600 };
const weekly = {
  used_percent: 74,
  window_minutes: 10080,
  resets_at: Math.floor(now / 1000) + 86400,
};
function report(timestamp: number, windows: unknown) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "event_msg",
    payload: { type: "token_count", rate_limits: windows },
  });
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bottleneck-usage-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("uses the newest quota report across sessions and returns the public contract", async () => {
  const root = await fixture();
  await mkdir(join(root, "nested"));
  await writeFile(
    join(root, "new.jsonl"),
    [
      'not JSON "rate_limits"',
      report(now - 1000, { primary, secondary: weekly }),
      report(now + 1000, { primary: { ...primary, used_percent: 99 } }),
    ].join("\n"),
  );
  await writeFile(
    join(root, "nested", "old.jsonl"),
    report(now - 2000, { primary: { ...primary, used_percent: 1 } }),
  );
  const usage = await getAgentUsage("codex", root, now);
  expect(operations["agents.usage"].output.parse(usage)).toEqual(usage);
  expect(usage.observedAt).toBe(now - 1000);
  expect(usage.primary).toEqual({ usedPercent: 32, resetsAt: primary.resets_at * 1000 });
  expect(usage.weekly).toEqual({ usedPercent: 74, resetsAt: weekly.resets_at * 1000 });
});

test("classifies a weekly-only primary by duration rather than position", async () => {
  const root = await fixture();
  await writeFile(
    join(root, "weekly.jsonl"),
    report(now - 1000, { primary: weekly, secondary: null }),
  );
  const usage = await getAgentUsage("codex", root, now);
  expect(usage.primary).toBeNull();
  expect(usage.weekly?.usedPercent).toBe(74);
});

test("keeps the last windows when running out of credits reports none", async () => {
  const root = await fixture();
  await writeFile(
    join(root, "maxed.jsonl"),
    [
      report(now - 2000, { primary, secondary: weekly }),
      report(now - 1000, { primary: null, secondary: null }),
    ].join("\n"),
  );
  const usage = await getAgentUsage("codex", root, now);
  expect(usage.observedAt).toBe(now - 2000);
  expect(usage.primary?.usedPercent).toBe(32);
  expect(usage.weekly?.usedPercent).toBe(74);
});

test("does not resurrect an older report when the newest windows have expired", async () => {
  const root = await fixture();
  await writeFile(
    join(root, "expired.jsonl"),
    [
      report(now - 2000, { primary }),
      report(now - 1000, { primary: { ...primary, resets_at: Math.floor(now / 1000) - 1 } }),
    ].join("\n"),
  );
  const usage = await getAgentUsage("codex", root, now);
  expect(usage.primary).toBeNull();
  expect(usage.weekly).toBeNull();
  expect(usage.detail).toContain("expired");
});

test("keeps the last windows and says why when Codex blocks a turn", async () => {
  const root = await fixture();
  const blocked = {
    primary: null,
    secondary: null,
    rate_limit_reached_type: "workspace_member_credits_depleted",
  };
  await writeFile(
    join(root, "blocked.jsonl"),
    [report(now - 2000, { primary, secondary: weekly }), report(now - 1000, blocked)].join("\n"),
  );
  const usage = await getAgentUsage("codex", root, now);
  expect(usage.observedAt).toBe(now - 2000);
  // Only the fullest window reads as used up.
  expect(usage.primary?.usedPercent).toBe(32);
  expect(usage.weekly?.usedPercent).toBe(100);
  expect(usage.detail).toContain("out of credits");

  await writeFile(join(root, "later.jsonl"), report(now - 500, { primary }));
  expect((await getAgentUsage("codex", root, now)).detail).not.toContain("out of credits");
});

test("ignores invalid and stale reports and handles missing directories or unsupported agents", async () => {
  const root = await fixture();
  await writeFile(
    join(root, "invalid.jsonl"),
    [
      report(now - 1000, { primary: { ...primary, used_percent: -10 } }),
      report(now - 8 * 86400000, { primary }),
    ].join("\n"),
  );
  for (const usage of [
    await getAgentUsage("codex", root, now),
    await getAgentUsage("codex", join(root, "missing"), now),
    await getAgentUsage("custom", root, now),
  ]) {
    expect(usage.primary).toBeNull();
    expect(usage.weekly).toBeNull();
    expect(usage.observedAt).toBeNull();
  }
});

const claudeNow = Date.parse("2026-07-04T23:00:00Z"); // 4pm in Los Angeles
const unsupported = () => Promise.reject(new Error("unsupported"));
const claudeReport = [
  "Current session: 37% used · resets Jul 4 at 8:09pm (America/Los_Angeles)",
  "Current week (all models): 12.5% used · resets Jul 9 at 10am (America/Los_Angeles)",
  "Current week (Sonnet only): 90% used · resets Jul 9 at 10am (America/Los_Angeles)",
].join("\n");

test("falls back to Claude's /usage text when the CLI cannot report JSON", async () => {
  const usage = await getAgentUsage("claude", "", claudeNow, {
    report: unsupported,
    text: async () => claudeReport,
  });
  expect(operations["agents.usage"].output.parse(usage)).toEqual(usage);
  expect(usage.observedAt).toBe(claudeNow);
  expect(usage.primary).toEqual({ usedPercent: 37, resetsAt: Date.parse("2026-07-05T03:09:00Z") });
  expect(usage.weekly).toEqual({ usedPercent: 12.5, resetsAt: Date.parse("2026-07-09T17:00:00Z") });
});

test("resolves Claude reset times without a date or across a year boundary", () => {
  expect(
    parseClaudeUsage("Current session: 5% used · resets 8pm (America/Los_Angeles)", claudeNow)
      .primary,
  ).toEqual({ usedPercent: 5, resetsAt: Date.parse("2026-07-05T03:00:00Z") });
  expect(
    parseClaudeUsage(
      "Current week (all models): 50% used · resets Jan 4 at 9am (America/Los_Angeles)",
      Date.parse("2026-12-31T22:00:00Z"),
    ).weekly,
  ).toEqual({ usedPercent: 50, resetsAt: Date.parse("2027-01-04T17:00:00Z") });
});

test("rejects stale or unparseable Claude reports", async () => {
  expect(
    parseClaudeUsage(
      "Current session: 5% used · resets Jul 3 at 5:03am (America/Los_Angeles)",
      claudeNow,
    ),
  ).toEqual({ primary: null, weekly: null });
  expect(
    parseClaudeUsage("Current session: 5% used · resets Jul 4 at 8pm (Not/A_Zone)", claudeNow)
      .primary,
  ).toBeNull();
  for (const [text, detail] of [
    [async () => "Total cost: $0.0000", "format may have changed"],
    [() => Promise.reject(new Error("ENOENT")), "installed and signed in"],
  ] as const) {
    const usage = await getAgentUsage("claude", "", claudeNow, { report: unsupported, text });
    expect(usage.primary).toBeNull();
    expect(usage.weekly).toBeNull();
    expect(usage.observedAt).toBeNull();
    expect(usage.detail).toContain(detail);
  }
});

test("skips the progress text Claude prints between usage and reset time", () => {
  expect(
    parseClaudeUsage(
      [
        "You are currently using your subscription to power your Claude Code usage",
        "",
        "Current session: 4% used · 6m of 5h · resets Dec 18 at 1:30am (America/Los_Angeles)",
        "Current week (all models): 2% used · day 3 of 7 · resets Dec 22 at 7pm (America/Los_Angeles)",
      ].join("\n"),
      Date.parse("2026-12-18T04:36:00Z"),
    ),
  ).toEqual({
    primary: { usedPercent: 4, resetsAt: Date.parse("2026-12-18T09:30:00Z") },
    weekly: { usedPercent: 2, resetsAt: Date.parse("2026-12-23T03:00:00Z") },
  });
});

// The fields Bottleneck reads from CLI 2.1.352's get_usage answer, plus some it ignores.
const claudeLimits = {
  subscription_type: "pro",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 13, resets_at: "2026-07-05T03:09:00+00:00", locked_reason: null },
    seven_day: { utilization: 18, resets_at: "2026-07-09T17:00:00+00:00", locked_reason: null },
    seven_day_opus: null,
  },
  behaviors: null,
};
const claudeWindows = {
  primary: { usedPercent: 13, resetsAt: Date.parse("2026-07-05T03:09:00Z") },
  weekly: { usedPercent: 18, resetsAt: Date.parse("2026-07-09T17:00:00Z") },
};

test("prefers Claude's JSON usage report over its text", async () => {
  const text = vi.fn(async () => claudeReport);
  const usage = await getAgentUsage("claude", "", claudeNow, {
    report: async () => claudeLimits,
    text,
  });
  expect(operations["agents.usage"].output.parse(usage)).toEqual(usage);
  expect(usage).toMatchObject({ ...claudeWindows, observedAt: claudeNow });
  expect(text).not.toHaveBeenCalled();
});

test("reads each Claude window on its own", () => {
  const { five_hour, seven_day } = claudeLimits.rate_limits;
  const parse = (five: unknown, seven: unknown) =>
    parseClaudeUsageReport(
      { rate_limits_available: true, rate_limits: { five_hour: five, seven_day: seven } },
      claudeNow,
    );
  expect(parse({ percent: 13 }, seven_day)).toMatchObject({
    primary: null,
    weekly: claudeWindows.weekly,
  });
  expect(parse(five_hour, undefined)).toMatchObject({
    primary: claudeWindows.primary,
    weekly: null,
  });
  expect(
    parseClaudeUsageReport({ rate_limits_available: true, rate_limits: { five_hour } }, claudeNow),
  ).toMatchObject({ primary: claudeWindows.primary, weekly: null });
  expect(parse({ ...five_hour, utilization: 104 }, null).primary?.usedPercent).toBe(100);
  expect(parse({ ...five_hour, resets_at: "2026-07-04T22:00:00Z" }, null).primary).toBeNull();
});

test("falls back to text when Claude's JSON report has no readable limits", async () => {
  for (const report of [{}, null, { rate_limits_available: true, rate_limits: null }]) {
    const usage = await getAgentUsage("claude", "", claudeNow, {
      report: async () => report,
      text: async () => claudeReport,
    });
    expect(usage.primary?.usedPercent).toBe(37);
  }
});

test("explains when the Claude account has no plan limits", async () => {
  const text = vi.fn(async () => claudeReport);
  const usage = await getAgentUsage("claude", "", claudeNow, {
    report: async () => ({ rate_limits_available: false, rate_limits: null }),
    text,
  });
  expect(usage).toMatchObject({ primary: null, weekly: null, observedAt: null });
  expect(usage.detail).toContain("signed in with a subscription");
  expect(text).not.toHaveBeenCalled();
});

test("asks the Claude CLI for usage over its control protocol", async () => {
  const cli = (response: string) => [
    "-e",
    `let input = "";
    process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
      const message = JSON.parse(input);
      if (message.type !== "control_request" || message.request.subtype !== "get_usage") process.exit(1);
      if (message.request.skip_behaviors !== true) process.exit(1);
      console.log("not json");
      console.log(JSON.stringify({ type: "system" }));
      console.log(JSON.stringify({
        type: "control_response",
        response: { request_id: message.request_id, ...${response} },
      }));
    });`,
  ];
  await expect(
    readClaudeUsageReport(
      process.execPath,
      cli(JSON.stringify({ subtype: "success", response: claudeLimits })),
    ),
  ).resolves.toEqual(claudeLimits);
  await expect(
    readClaudeUsageReport(process.execPath, cli(`{ subtype: "error", error: "Unsupported" }`)),
  ).rejects.toThrow("rejected");
  await expect(readClaudeUsageReport(process.execPath, ["-e", ""])).rejects.toThrow("exited");
});

test("stops a Claude CLI that never answers", async () => {
  const root = await fixture();
  const marker = join(root, "stopped");
  await expect(
    readClaudeUsageReport(
      process.execPath,
      [
        "-e",
        `process.on("SIGTERM", () => { require("node:fs").writeFileSync(${JSON.stringify(marker)}, "yes"); process.exit(1); });
        setInterval(() => {}, 1000);`,
      ],
      500,
    ),
  ).rejects.toThrow();
  expect(await readFile(marker, "utf8")).toBe("yes");
});

const grokNow = Date.parse("2026-10-20T19:00:00Z");
const grokWeekly = {
  config: {
    creditUsagePercent: 52,
    currentPeriod: {
      type: "USAGE_PERIOD_TYPE_WEEKLY",
      start: "2026-10-14T16:42:40.884Z",
      end: "2026-10-21T16:42:40.884Z",
    },
  },
};

test("reads Grok's weekly allowance and reset time", async () => {
  const usage = await getAgentUsage("grok", "", grokNow, undefined, async () => grokWeekly);
  expect(operations["agents.usage"].output.parse(usage)).toEqual(usage);
  expect(usage.observedAt).toBe(grokNow);
  expect(usage.primary).toBeNull();
  expect(usage.weekly).toEqual({
    usedPercent: 52,
    resetsAt: Date.parse("2026-10-21T16:42:40.884Z"),
  });
  expect(usage.detail).toBe("From Grok's /usage report.");
});

test("maps a monthly Grok allowance onto the short window and clamps over-limit percents", () => {
  expect(
    parseGrokUsage(
      {
        config: {
          creditUsagePercent: 140,
          currentPeriod: {
            type: "USAGE_PERIOD_TYPE_MONTHLY",
            end: "2026-11-20T16:42:40.884Z",
          },
        },
      },
      grokNow,
    ),
  ).toEqual({
    primary: { usedPercent: 100, resetsAt: Date.parse("2026-11-20T16:42:40.884Z") },
    weekly: null,
  });
  const usage = parseGrokUsage(
    {
      config: {
        creditUsagePercent: 10,
        currentPeriod: {
          start: "2026-10-14T16:42:40.884Z",
          end: "2026-10-21T16:42:40.884Z",
        },
      },
    },
    grokNow,
  );
  expect(usage.weekly?.usedPercent).toBe(10);
  expect(usage.primary).toBeNull();
});

test("rejects expired or unusable Grok reports", async () => {
  expect(
    parseGrokUsage(
      {
        config: {
          creditUsagePercent: 10,
          currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-10-01T00:00:00Z" },
        },
      },
      grokNow,
    ),
  ).toEqual({ primary: null, weekly: null });
  expect(parseGrokUsage({ config: { creditUsagePercent: -1 } }, grokNow).weekly).toBeNull();
  for (const read of [async () => ({ config: {} }), () => Promise.reject(new Error("ENOENT"))]) {
    const usage = await getAgentUsage("grok", "", grokNow, undefined, read);
    expect(usage.primary).toBeNull();
    expect(usage.weekly).toBeNull();
    expect(usage.observedAt).toBeNull();
    expect(usage.detail).toContain("signed in");
  }
});

test("asks Grok for the billing report without opening a session", async () => {
  const root = await fixture();
  const seen = join(root, "seen");
  const script = join(root, "grok.cjs");
  await writeFile(seen, "");
  await writeFile(
    script,
    `
const { appendFileSync } = require("node:fs");
let buffer = "";
process.stdout.write("ready\\n");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    appendFileSync(process.env.SEEN, message.method + "\\n");
    if (message.method === "initialize") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notice", params: {} }) + "\\n");
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1 } }) + "\\n");
    } else if (message.method === "_x.ai/billing") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: ${JSON.stringify(grokWeekly)},
      }) + "\\n");
    } else {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        error: { message: "unexpected" },
      }) + "\\n");
    }
  }
});
`,
  );
  process.env["SEEN"] = seen;
  try {
    const usage = await getAgentUsage("grok", "", grokNow, undefined, () =>
      readGrokUsage(process.execPath, [script], 3_000),
    );
    expect(usage.weekly?.usedPercent).toBe(52);
    expect(usage.primary).toBeNull();
  } finally {
    delete process.env["SEEN"];
  }
  expect(await readFile(seen, "utf8")).toBe("initialize\n_x.ai/billing\n");
});
