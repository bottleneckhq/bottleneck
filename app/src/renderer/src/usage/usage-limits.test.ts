import { expect, test, vi } from "vitest";

import {
  agentLimits,
  dayMs,
  describeWindow,
  formatDuration,
  formatMoment,
  limitsVerdict,
  projectedPercent,
  type Usage,
} from "./usage-limits";

vi.mock("../api", () => ({ api: { call: vi.fn() } }));

const now = new Date(2026, 11, 17, 14).getTime();
const hour = 60 * 60 * 1000;
const usage = (fields: Partial<Usage>): Usage => ({
  provider: "claude",
  checkedAt: now,
  observedAt: now,
  primary: null,
  weekly: null,
  detail: "",
  ...fields,
});
const week = (usedPercent: number, daysLeft: number) => ({
  usedPercent,
  resetsAt: now + daysLeft * dayMs,
});

test("forecasts when a limit ends at the average pace so far", () => {
  // 80% in four days leaves one more day.
  const { main } = agentLimits(usage({ weekly: week(80, 3) }), now)!;
  expect(main.kind).toBe("week");
  expect(main.runsOutAt).toBeCloseTo(now + dayMs, -3);
  expect(agentLimits(usage({ weekly: week(50, 3) }), now)!.main.runsOutAt).toBeNull();
  expect(agentLimits(usage({ weekly: week(0, 3) }), now)!.main.runsOutAt).toBeNull();
  expect(agentLimits(usage({ weekly: week(100, 3) }), now)!.main.runsOutAt).toBe(now);
});

test("projects the share used by the reset, up to the limit", () => {
  const project = (used: number, left: number) =>
    projectedPercent(agentLimits(usage({ weekly: week(used, left) }), now)!.main, now);
  expect(project(40, 3)).toBeCloseTo(70);
  expect(project(80, 3)).toBe(100);
  expect(project(20, 6.5)).toBeNull();
  expect(project(100, 3)).toBeNull();
});

test("does not forecast from the first tenth of a window", () => {
  expect(agentLimits(usage({ weekly: week(20, 6.5) }), now)!.main.runsOutAt).toBeNull();
  expect(agentLimits(usage({ weekly: week(20, 6) }), now)!.main.runsOutAt).not.toBeNull();
});

test("reads the short window as a session, or as Grok's month", () => {
  const primary = { usedPercent: 10, resetsAt: now + 2 * hour };
  const both = agentLimits(usage({ primary, weekly: week(10, 2) }), now)!;
  expect([both.main.kind, both.session?.kind]).toEqual(["week", "session"]);
  expect(agentLimits(usage({ primary }), now)).toMatchObject({
    main: { kind: "session", startsAt: now - 3 * hour },
    session: null,
  });
  const resetsAt = new Date(2027, 0, 2).getTime();
  const grok = usage({ provider: "grok", primary: { usedPercent: 64, resetsAt } });
  expect(agentLimits(grok, now)!.main).toMatchObject({
    kind: "month",
    startsAt: new Date(2026, 11, 2).getTime(),
  });
});

test("ignores windows that have already reset", () => {
  const primary = { usedPercent: 90, resetsAt: now - 1 };
  expect(agentLimits(usage({ primary }), now)).toBeNull();
  expect(agentLimits(usage({ primary, weekly: week(10, 2) }), now)!.session).toBeNull();
});

test("names the next agent to run out and those with room until it resets", () => {
  const claude = agentLimits(usage({ weekly: week(80, 3) }), now)!;
  const codex = agentLimits(usage({ provider: "codex", weekly: week(10, 3) }), now)!;
  const grok = agentLimits(usage({ provider: "grok", weekly: week(70, 3) }), now)!;
  const verdict = limitsVerdict([codex, grok, claude], now)!;
  expect(verdict.title).toMatch(/^Claude runs out .* at this pace\.$/);
  // Grok also ends before Claude is back.
  expect(verdict.detail).toMatch(/2d later\. Codex has room until then\.$/);
  expect(limitsVerdict([codex], now)!.title).toBe("No agent is on pace to run out.");
  expect(limitsVerdict([], now)).toBeNull();
  const empty = agentLimits(usage({ weekly: week(100, 3) }), now)!;
  expect(limitsVerdict([empty], now)!.title).toBe("Claude has run out.");
  expect(describeWindow(empty.main, now)).toMatch(/^Out until /);
});

test("counts a session that runs out before the week does", () => {
  const primary = { usedPercent: 90, resetsAt: now + 2 * hour };
  const limits = agentLimits(usage({ primary, weekly: week(10, 3) }), now)!;
  expect(limitsVerdict([limits], now)!.detail).toMatch(/2h later\.$/);
});

test("writes times as briefly as they stay clear", () => {
  const at = (time: number, options: Intl.DateTimeFormatOptions) =>
    new Date(time).toLocaleString([], options);
  // A window that ends one second early still reads as the hour.
  const reset = new Date(2026, 11, 20, 8, 59, 59).getTime();
  expect(formatMoment(reset, now)).toBe(
    `${at(reset, { weekday: "short" })} ${at(reset + 1000, { hour: "numeric" })}`,
  );
  expect(formatMoment(now + 2 * hour, now)).toBe(
    at(now + 2 * hour, { hour: "numeric", minute: "2-digit" }),
  );
  expect(formatMoment(now + 16 * dayMs, now)).toBe(
    at(now + 16 * dayMs, { month: "short", day: "numeric" }),
  );
  expect([20 * 60_000, 5 * hour, 25 * hour, 48 * hour].map(formatDuration)).toEqual([
    "20m",
    "5h",
    "1d 1h",
    "2d",
  ]);
});
