import type { operations } from "#api";
import type { AgentProvider } from "#schema";
import type { z } from "zod";

import { api } from "../api";
import { providerLabels } from "../board/task-display";

export type Usage = z.infer<(typeof operations)["agents.usage"]["output"]>;
const cachedUsage = new Map<AgentProvider, Usage>();
const pendingUsage = new Map<AgentProvider, Promise<Usage>>();

export const lastUsage = (provider: AgentProvider): Usage | undefined => cachedUsage.get(provider);

export function loadUsage(provider: AgentProvider): Promise<Usage> {
  const pending = pendingUsage.get(provider);
  if (pending) return pending;
  const request = api
    .call("agents.usage", { provider })
    .then((usage) => {
      cachedUsage.set(provider, usage);
      return usage;
    })
    .finally(() => {
      pendingUsage.delete(provider);
    });
  pendingUsage.set(provider, request);
  return request;
}

export const usageLevel = (usedPercent: number): "high" | "warning" | "normal" =>
  usedPercent >= 90 ? "high" : usedPercent >= 70 ? "warning" : "normal";

const hourMs = 60 * 60 * 1000;
export const dayMs = 24 * hourMs;

export interface LimitWindow {
  kind: "session" | "week" | "month";
  usedPercent: number;
  startsAt: number;
  resetsAt: number;
  /** When the allowance ends at the average pace so far, or null if that is after the reset. */
  runsOutAt: number | null;
}
export interface AgentLimits {
  provider: AgentProvider;
  /** The longest window reported, which decides how long the agent lasts. */
  main: LimitWindow;
  /** The five-hour window, when a longer one is reported too. */
  session: LimitWindow | null;
}

/** Early in a window, one busy hour would look like the pace for all of it. */
const paceKnown = ({ startsAt, resetsAt }: { startsAt: number; resetsAt: number }, now: number) =>
  now - startsAt >= (resetsAt - startsAt) / 10;

/** The share used at the reset if the average pace so far holds, or null when it is too early. */
export function projectedPercent(window: LimitWindow, now: number): number | null {
  if (window.usedPercent >= 100 || !paceKnown(window, now)) return null;
  const { startsAt, resetsAt, usedPercent } = window;
  return Math.min(100, (usedPercent / (now - startsAt)) * (resetsAt - startsAt));
}

function limitWindow(
  kind: LimitWindow["kind"],
  value: Usage["primary"],
  now: number,
): LimitWindow | null {
  // An expired window says nothing about the current one.
  if (!value || value.resetsAt <= now) return null;
  const { usedPercent, resetsAt } = value;
  const start = new Date(resetsAt);
  if (kind === "month") start.setMonth(start.getMonth() - 1);
  else start.setTime(resetsAt - (kind === "week" ? 7 * dayMs : 5 * hourMs));
  const startsAt = start.getTime();
  const elapsed = now - startsAt;

  let runsOutAt: number | null = null;
  if (usedPercent >= 100) runsOutAt = now;
  else if (usedPercent > 0 && paceKnown({ startsAt, resetsAt }, now)) {
    const end = now + ((100 - usedPercent) / usedPercent) * elapsed;
    if (end < resetsAt) runsOutAt = end;
  }
  return { kind, usedPercent, startsAt, resetsAt, runsOutAt };
}

/** Reads a quota report as windows with a forecast, or null when it has no current window. */
export function agentLimits(usage: Usage, now: number): AgentLimits | null {
  const { provider } = usage;
  const week = limitWindow("week", usage.weekly, now);
  // Grok's allowance can be monthly; the others report a five-hour session.
  const short = limitWindow(provider === "grok" ? "month" : "session", usage.primary, now);
  const main = week ?? short;
  return main && { provider, main, session: week && short?.kind === "session" ? short : null };
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** A time as briefly as it stays clear: "4:10 PM" today, "Sat 7 AM" this week, else "Jan 2". */
export function formatMoment(time: number, now: number): string {
  // Reports often end a window one second before the hour.
  const minute = Math.round(time / 60_000) * 60_000;
  if (Math.abs(minute - now) >= 7 * dayMs)
    return new Date(minute).toLocaleDateString([], { month: "short", day: "numeric" });
  const date = new Date(minute);
  if (sameDay(minute, now))
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const clock = date.toLocaleTimeString([], {
    hour: "numeric",
    ...(date.getMinutes() ? { minute: "2-digit" } : {}),
  });
  // Joined here because a locale's own format puts a comma mid-sentence.
  return `${date.toLocaleDateString([], { weekday: "short" })} ${clock}`;
}

/** A forecast is rough, so past today it is given to the hour. */
export const formatForecast = (time: number, now: number): string =>
  formatMoment(sameDay(time, now) ? time : Math.round(time / hourMs) * hourMs, now);

export function formatDuration(ms: number): string {
  if (ms < hourMs) return `${Math.max(1, Math.round(ms / 60_000))}m`;
  const hours = Math.round(ms / hourMs);
  if (hours < 24) return `${hours}h`;
  return hours % 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours / 24}d`;
}

/** What a window's owner needs to know: when it ends and when it starts again. */
export function describeWindow({ runsOutAt, resetsAt }: LimitWindow, now: number): string {
  const resets = formatMoment(resetsAt, now);
  if (runsOutAt === null) return `Resets ${resets}`;
  if (runsOutAt <= now) return `Out until ${resets}`;
  return `Runs out ${formatForecast(runsOutAt, now)}, resets ${resets}`;
}

const list = new Intl.ListFormat("en-US", { type: "conjunction" });

/** The next agent to run out and which can take over, or null without any limits. */
export function limitsVerdict(
  agents: readonly AgentLimits[],
  now: number,
): { title: string; detail: string } | null {
  if (agents.length === 0) return null;
  const ends = agents
    .flatMap(({ provider, main, session }) =>
      [main, session].flatMap((window) =>
        window?.runsOutAt == null
          ? []
          : [{ provider, at: window.runsOutAt, resetsAt: window.resetsAt }],
      ),
    )
    .sort((a, b) => a.at - b.at);
  const [first] = ends;
  if (!first)
    return {
      title: "No agent is on pace to run out.",
      detail: "Each one's limit resets before it would be used up.",
    };
  const name = providerLabels[first.provider];
  const out = first.at <= now;
  const spare = agents
    .filter(({ provider }) => !ends.some((e) => e.provider === provider && e.at < first.resetsAt))
    .map(({ provider }) => providerLabels[provider]);
  return {
    title: out
      ? `${name} has run out.`
      : `${name} runs out ${formatForecast(first.at, now)} at this pace.`,
    detail: [
      out
        ? `It resets ${formatMoment(first.resetsAt, now)}.`
        : `It resets ${formatMoment(first.resetsAt, now)}, ${formatDuration(first.resetsAt - first.at)} later.`,
      spare.length > 0 &&
        `${list.format(spare)} ${spare.length > 1 ? "have" : "has"} room until then.`,
    ]
      .filter(Boolean)
      .join(" "),
  };
}
