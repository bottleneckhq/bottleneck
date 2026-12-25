import { createElement, useEffect } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { api } from "../api";
import { AgentUsage, UsageDisplay } from "./AgentUsage";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useEffect: vi.fn(),
}));
vi.mock("../api", () => ({ api: { call: vi.fn() } }));

const base = {
  provider: "codex" as const,
  checkedAt: 1000,
  observedAt: 500,
  primary: null,
  weekly: null,
  detail: "Local quota report",
};

const visibleText = (html: string) => html.replace(/<[^>]+>/g, "");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("shows weekly-only quota without a phantom short-window figure", () => {
  const resetsAt = 86400000;
  const html = renderToStaticMarkup(
    createElement(UsageDisplay, {
      usage: { ...base, weekly: { usedPercent: 74, resetsAt } },
    }),
  );
  const reset = new Date(resetsAt).toLocaleString([], {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  expect(visibleText(html)).toBe(`74% ${reset}`);
  expect(html).toContain("74% weekly");
  expect(html).toContain("Resets");
  expect(html).toContain("Recorded");
});

test("shows both quota windows and distinguishes unavailable data from zero usage", () => {
  const html = renderToStaticMarkup(
    createElement(UsageDisplay, {
      usage: {
        ...base,
        primary: { usedPercent: 0, resetsAt: 5000 },
        weekly: { usedPercent: 92, resetsAt: 86400000 },
      },
    }),
  );
  expect(html).toContain("0% used");
  expect(html).toContain("92% weekly");
  const primaryReset = new Date(5000).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  const weeklyReset = new Date(86400000).toLocaleString([], {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  expect(visibleText(html)).toBe(`0% ${primaryReset}92% ${weeklyReset}`);
  const unavailable = renderToStaticMarkup(createElement(UsageDisplay, { usage: base }));
  expect(unavailable).toContain("Usage unavailable");
  expect(unavailable).not.toContain("0%");
});

test("shows the date for a short-window reset more than a day away", () => {
  const resetsAt = Date.parse("2027-06-15T18:30:00Z");
  const html = renderToStaticMarkup(
    createElement(UsageDisplay, {
      usage: { ...base, primary: { usedPercent: 40, resetsAt } },
    }),
  );
  const reset = new Date(resetsAt).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  expect(visibleText(html)).toBe(`40% ${reset}`);
});

test("reuses a pending check and shows the last report on remount before refreshing", async () => {
  const report = {
    ...base,
    provider: "antigravity" as const,
    weekly: { usedPercent: 37, resetsAt: 86400000 },
  };
  const initial = deferred<typeof report>();
  const refresh = deferred<typeof report>();
  vi.mocked(api.call).mockReturnValueOnce(initial.promise).mockReturnValueOnce(refresh.promise);

  function render(provider: "antigravity" | "codex" = "antigravity") {
    return renderToStaticMarkup(createElement(AgentUsage, { provider, onOpenDetails: () => {} }));
  }
  function startCheck() {
    return vi.mocked(useEffect).mock.lastCall![0]();
  }

  expect(render()).toContain("Checking usage…");
  startCheck()?.();
  expect(render()).toContain("Checking usage…");
  startCheck()?.();
  expect(api.call).toHaveBeenCalledTimes(1);

  // The read can finish after both mounts leave the page.
  initial.resolve(report);
  await vi.waitFor(() => expect(render()).toContain("37%"));
  expect(render("codex")).toContain("Checking usage…");
  expect(render()).toContain("37%");
  const cleanup = startCheck();
  expect(api.call).toHaveBeenCalledTimes(2);
  expect(render()).toContain("37%");

  refresh.resolve({ ...report, weekly: { ...report.weekly, usedPercent: 62 } });
  await vi.waitFor(() => expect(render()).toContain("62%"));
  cleanup?.();
});
