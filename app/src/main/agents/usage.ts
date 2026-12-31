import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";

import type { operations } from "#api";
import type { AgentProvider } from "#schema";
import { z } from "zod";

import { antigravityEnvironment, resolveAntigravityExecutable } from "./antigravity.js";
import { claudeEnvironment, resolveClaudeExecutable } from "./claude.js";
import { grokEnvironment, resolveGrokExecutable } from "./grok.js";

export type AgentUsage = z.infer<(typeof operations)["agents.usage"]["output"]>;
type UsageWindow = NonNullable<AgentUsage["primary"]>;

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const resetGrace = 10 * 60 * 1000;

/** Converts a wall-clock time in `timeZone` to epoch milliseconds. */
function zonedTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  const offset = (utc: number) => {
    const parts = Object.fromEntries(
      format.formatToParts(utc).map((part) => [part.type, Number(part.value)]),
    );
    return (
      Date.UTC(
        parts["year"]!,
        parts["month"]! - 1,
        parts["day"]!,
        parts["hour"]!,
        parts["minute"]!,
        parts["second"]!,
      ) - utc
    );
  };
  const wall = Date.UTC(year, month, day, hour, minute);
  return wall - offset(wall - offset(wall));
}

/**
 * Resolves "Jul 4 at 8:09pm" or "8:09pm" in `timeZone`. The CLI omits the year,
 * so only a time that could end the current window is accepted.
 */
function resetTime(text: string, timeZone: string, windowMs: number, now: number): number | null {
  const match = /^(?:([a-z]{3,9})\s+(\d{1,2})\s+at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)$/i.exec(
    text.trim(),
  );
  if (!match) return null;
  const hour = (Number(match[3]) % 12) + (match[5]!.toLowerCase() === "pm" ? 12 : 0);
  const minute = Number(match[4] ?? 0);
  try {
    const today = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "numeric",
        day: "numeric",
      })
        .formatToParts(now)
        .map((part) => [part.type, Number(part.value)]),
    );
    const year = today["year"]!;
    const month = match[1]
      ? months.indexOf(match[1].slice(0, 3).toLowerCase())
      : today["month"]! - 1;
    if (month < 0) return null;
    const candidates = match[1]
      ? [year - 1, year, year + 1].map((y) =>
          zonedTime(y, month, Number(match[2]), hour, minute, timeZone),
        )
      : [0, 1].map((days) => zonedTime(year, month, today["day"]! + days, hour, minute, timeZone));
    return (
      candidates.find((time) => time > now - resetGrace && time <= now + windowMs + resetGrace) ??
      null
    );
  } catch {
    return null; /* Unknown time zone. */
  }
}

/**
 * Parses the session and all-model weekly lines that `claude -p /usage` prints.
 * Text between "used" and "resets", such as "6m of 5h", varies by CLI version and is skipped.
 */
export function parseClaudeUsage(stdout: string, now = Date.now()) {
  function window(label: RegExp, windowMs: number): UsageWindow | null {
    for (const line of stdout.split(/\r?\n/)) {
      const match =
        /^\s*([^:]+):\s*(\d{1,3}(?:\.\d+)?)%\s*used\b.*?\bresets\s+(.+?)\s*\(([^)]+)\)\s*$/i.exec(
          line,
        );
      if (!match || !label.test(match[1]!.trim())) continue;
      const resetsAt = resetTime(match[3]!, match[4]!, windowMs, now);
      return resetsAt === null ? null : { usedPercent: Math.min(100, Number(match[2])), resetsAt };
    }
    return null;
  }
  return {
    primary: window(/^current session$/i, 5 * 60 * 60 * 1000),
    weekly: window(/^current week(?: \(all models\))?$/i, 7 * 24 * 60 * 60 * 1000),
  };
}

/** `/usage` is a local command; it reports account limits without starting a model turn. */
function readClaudeUsage(): Promise<string> {
  const env = claudeEnvironment();
  return new Promise((resolve, reject) => {
    const child = execFile(
      resolveClaudeExecutable(env),
      ["--print", "--no-session-persistence", "/usage"],
      { env, cwd: homedir(), timeout: 15_000, maxBuffer: 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    // Close stdin so print mode never waits on piped input.
    child.stdin?.end();
  });
}

const claudeResponseSchema = z.object({
  type: z.literal("control_response"),
  response: z.object({
    request_id: z.string(),
    subtype: z.string(),
    response: z.unknown().optional(),
  }),
});
const claudeUsageSchema = z.object({
  rate_limits_available: z.boolean(),
  rate_limits: z
    .object({ five_hour: z.unknown().optional(), seven_day: z.unknown().optional() })
    .nullish(),
});
const claudeWindowSchema = z.object({
  utilization: z.number().finite().min(0),
  resets_at: z.string(),
});

/** Parses a `get_usage` answer. Each window stands alone, so one bad window cannot hide the other. */
export function parseClaudeUsageReport(report: unknown, now = Date.now()) {
  const parsed = claudeUsageSchema.safeParse(report);
  function window(value: unknown): UsageWindow | null {
    const limit = claudeWindowSchema.safeParse(value);
    if (!limit.success) return null;
    const resetsAt = Date.parse(limit.data.resets_at);
    if (!Number.isFinite(resetsAt) || resetsAt <= now) return null;
    return { usedPercent: Math.min(100, limit.data.utilization), resetsAt };
  }
  return {
    /** False when the account has no plan limits, such as signed out or using an API key. */
    available: !parsed.success || parsed.data.rate_limits_available,
    primary: window(parsed.data?.rate_limits?.five_hour),
    weekly: window(parsed.data?.rate_limits?.seven_day),
  };
}

/**
 * Asks the CLI for the data behind `/usage` as JSON. This starts no model turn.
 * The CLI marks `get_usage` experimental, so callers fall back to the `/usage` text.
 */
export function readClaudeUsageReport(
  executable?: string,
  args: readonly string[] = [
    "--safe-mode",
    "--print",
    "--verbose",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--no-session-persistence",
    "--strict-mcp-config",
  ],
  timeoutMs = 10_000,
): Promise<unknown> {
  const env = claudeEnvironment();
  const requestId = "bottleneck_usage";
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable ?? resolveClaudeExecutable(env),
      [...args],
      { env, cwd: homedir(), timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) return reject(error);
        for (const line of stdout.split("\n")) {
          try {
            const message = claudeResponseSchema.safeParse(JSON.parse(line));
            if (!message.success || message.data.response.request_id !== requestId) continue;
            const { subtype, response } = message.data.response;
            if (subtype === "success") return resolve(response);
            return reject(new Error("Claude rejected the usage request."));
          } catch {
            /* Ignore output that is not a protocol message. */
          }
        }
        reject(new Error("Claude exited before reporting usage."));
      },
    );
    // A CLI that exits early closes the pipe; the callback above reports that failure.
    child.stdin?.on("error", () => {});
    child.stdin?.end(
      `${JSON.stringify({
        type: "control_request",
        request_id: requestId,
        // Skips a scan of recent transcripts that only feeds usage advice.
        request: { subtype: "get_usage", skip_behaviors: true },
      })}\n`,
    );
  });
}

interface ClaudeUsageReaders {
  report: () => Promise<unknown>;
  text: () => Promise<string>;
}

async function getClaudeUsage(now: number, read: ClaudeUsageReaders): Promise<AgentUsage> {
  const result: AgentUsage = {
    provider: "claude",
    checkedAt: now,
    observedAt: null,
    primary: null,
    weekly: null,
    detail: "Claude did not report account usage. Check that Claude is installed and signed in.",
  };
  const unreadable =
    "Claude responded, but Bottleneck could not read any usage limits. The report format may have changed.";
  try {
    const { available, primary, weekly } = parseClaudeUsageReport(await read.report(), now);
    if (!available) {
      result.detail =
        "Claude has no plan limits to report. Check that Claude is signed in with a subscription; API keys have no account quota.";
      return result;
    }
    if (primary || weekly)
      return { ...result, primary, weekly, observedAt: now, detail: "From Claude's usage report." };
    result.detail = unreadable;
  } catch {
    /* Older CLIs do not support the request. */
  }
  try {
    const { primary, weekly } = parseClaudeUsage(await read.text(), now);
    if (primary || weekly)
      return {
        ...result,
        primary,
        weekly,
        observedAt: now,
        detail: "From Claude's /usage report.",
      };
    result.detail = unreadable;
  } catch {
    /* Keep the detail from the first attempt. */
  }
  return result;
}

const grokBillingSchema = z.object({
  config: z.object({
    creditUsagePercent: z.number().finite().min(0).max(1000),
    currentPeriod: z.object({
      type: z.string().optional(),
      start: z.string().optional(),
      end: z.string(),
    }),
  }),
});
const dayMs = 24 * 60 * 60 * 1000;

/**
 * Maps Grok's plan allowance onto the short and weekly windows. The period is
 * the reset time `/usage` shows. A week fills `weekly`; a month fills `primary`.
 */
export function parseGrokUsage(report: unknown, now = Date.now()) {
  const parsed = grokBillingSchema.safeParse(report);
  if (!parsed.success) return { primary: null, weekly: null };
  const period = parsed.data.config.currentPeriod;
  const resetsAt = Date.parse(period.end);
  if (!Number.isFinite(resetsAt) || resetsAt <= now) return { primary: null, weekly: null };
  const name = period.type?.toLowerCase() ?? "";
  const start = period.start === undefined ? Number.NaN : Date.parse(period.start);
  const length = Number.isFinite(start) ? resetsAt - start : Number.NaN;
  const slot = name.includes("week")
    ? "weekly"
    : name.includes("month")
      ? "primary"
      : length >= 6 * dayMs && length <= 8 * dayMs
        ? "weekly"
        : length >= 27 * dayMs && length <= 32 * dayMs
          ? "primary"
          : null;
  if (!slot) return { primary: null, weekly: null };
  const value = {
    usedPercent: Math.min(100, parsed.data.config.creditUsagePercent),
    resetsAt,
  };
  return slot === "weekly" ? { primary: null, weekly: value } : { primary: value, weekly: null };
}

/**
 * The TUI's `/usage` command shows this allowance. Headless mode has no slash
 * command, so this asks the agent for the same billing report. `initialize`
 * then `_x.ai/billing` creates no session and sends no prompt.
 */
export function readGrokUsage(
  executable = resolveGrokExecutable(),
  args: readonly string[] = ["agent", "--no-leader", "stdio"],
  timeoutMs = 15_000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      env: grokEnvironment(),
      cwd: homedir(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    let bytes = 0;
    let done = false;
    let phase: "initialize" | "billing" = "initialize";
    const finish = (result: unknown | Error) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      child.stdin.end();
      child.kill("SIGTERM");
      // Grok stops MCP servers it started during initialize after SIGTERM.
      const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
      force.unref();
      child.once("close", () => clearTimeout(force));
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const timeout = setTimeout(() => finish(new Error("Grok usage request timed out.")), timeoutMs);
    const send = (message: unknown) => {
      if (!done) child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    child.on("error", () =>
      finish(new Error("Could not start Grok. Install the CLI and sign in with grok login.")),
    );
    child.stdin.on("error", () => finish(new Error("Grok usage connection closed.")));
    child.on("close", () => finish(new Error("Grok exited before reporting usage.")));
    const observe = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 1_000_000) finish(new Error("Grok usage exceeded its output limit."));
    };
    child.stderr.on("data", observe);
    child.stdout.on("data", (chunk: Buffer) => {
      if (done) return;
      observe(chunk);
      if (done) return;
      buffer += decoder.write(chunk);
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (done || !line.trim()) continue;
        let message: { id?: unknown; result?: unknown; error?: unknown };
        try {
          const parsed: unknown = JSON.parse(line);
          if (parsed === null || typeof parsed !== "object") continue;
          message = parsed;
        } catch {
          continue;
        }
        if (message.id === 1 && phase === "initialize") {
          if (message.error) {
            finish(new Error("Grok rejected initialization."));
            break;
          }
          phase = "billing";
          send({ jsonrpc: "2.0", id: 2, method: "_x.ai/billing", params: {} });
          continue;
        }
        if (message.id === 2 && phase === "billing") {
          finish(
            message.error
              ? new Error("Grok rejected the usage request.")
              : (message.result ?? null),
          );
          break;
        }
      }
    });
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "bottleneck", version: "0.0.0" },
      },
    });
  });
}

async function getGrokUsage(now: number, read: () => Promise<unknown>): Promise<AgentUsage> {
  const result: AgentUsage = {
    provider: "grok",
    checkedAt: now,
    observedAt: null,
    primary: null,
    weekly: null,
    detail: "Grok did not report account usage. Check that Grok is installed and signed in.",
  };
  try {
    Object.assign(result, parseGrokUsage(await read(), now));
  } catch {
    return result;
  }
  if (!result.primary && !result.weekly) return result;
  result.observedAt = now;
  result.detail = result.weekly
    ? "From Grok's /usage report."
    : "From Grok's /usage report. This allowance resets monthly.";
  return result;
}
const antigravityUsageSchema = z.object({
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z.array(
        z.object({
          name: z.string(),
          buckets: z.array(
            z.object({
              window: z.string(),
              remaining_fraction: z.number().finite().min(0).max(1),
              reset_time: z.string(),
            }),
          ),
        }),
      ),
    }),
  }),
});

/**
 * Each model group has its own weekly limit. The group closest to its limit
 * fills `weekly`, and detail names every group. Other windows are not shown.
 */
export function parseAntigravityUsage(report: unknown, now = Date.now()) {
  const parsed = antigravityUsageSchema.safeParse(report);
  const groups = (parsed.success ? parsed.data.command.data.groups : []).flatMap((group) =>
    group.buckets
      .filter((bucket) => bucket.window === "weekly")
      .map((bucket) => ({
        name: group.name,
        // Rounded so floating-point fractions do not show as 41.000000000000004%.
        usedPercent: Math.round((1 - bucket.remaining_fraction) * 1000) / 10,
        resetsAt: Date.parse(bucket.reset_time),
      }))
      .filter((bucket) => Number.isFinite(bucket.resetsAt) && bucket.resetsAt > now),
  );
  const weekly = groups.reduce<(typeof groups)[number] | null>(
    (most, group) => (!most || group.usedPercent > most.usedPercent ? group : most),
    null,
  );
  return {
    primary: null,
    weekly: weekly && { usedPercent: weekly.usedPercent, resetsAt: weekly.resetsAt },
    groups: groups.map((group) => `${group.name}: ${group.usedPercent}% used`),
  };
}

/** Print-mode `/usage` starts no agent turn, spends no quota, and saves no conversation. */
function readAntigravityUsage(): Promise<unknown> {
  const env = antigravityEnvironment();
  return new Promise((resolve, reject) => {
    const child = execFile(
      resolveAntigravityExecutable(env),
      ["--print", "/usage", "--output-format", "json"],
      { env, cwd: homedir(), timeout: 15_000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolve(JSON.parse(stdout));
        } catch (cause) {
          reject(new Error("Antigravity's usage report was not JSON.", { cause }));
        }
      },
    );
    child.stdin?.end();
  });
}

async function getAntigravityUsage(now: number, read: () => Promise<unknown>): Promise<AgentUsage> {
  const result: AgentUsage = {
    provider: "antigravity",
    checkedAt: now,
    observedAt: null,
    primary: null,
    weekly: null,
    detail:
      "Antigravity did not report account usage. Check that agy is installed and signed in with Google; API keys have no account quota.",
  };
  let parsed: ReturnType<typeof parseAntigravityUsage>;
  try {
    parsed = parseAntigravityUsage(await read(), now);
  } catch {
    return result;
  }
  if (!parsed.weekly) return result;
  result.observedAt = now;
  result.weekly = parsed.weekly;
  result.detail = `From Antigravity's /usage report. ${parsed.groups.join("; ")}.`;
  return result;
}

const windowSchema = z.object({
  used_percent: z.number().finite().min(0).max(100),
  window_minutes: z.number().positive(),
  resets_at: z.number().int().nonnegative(),
});
const reportSchema = z.object({
  timestamp: z.string(),
  type: z.literal("event_msg"),
  payload: z.object({
    type: z.literal("token_count"),
    rate_limits: z.object({
      primary: windowSchema.nullable().optional(),
      secondary: windowSchema.nullable().optional(),
      rate_limit_reached_type: z.string().nullable().optional(),
    }),
  }),
});

/** Read quota reports only; never launch a turn or expose session contents. */
export async function getAgentUsage(
  provider: AgentProvider,
  sessionsDir = join(process.env["CODEX_HOME"] || join(homedir(), ".codex"), "sessions"),
  now = Date.now(),
  readClaude: ClaudeUsageReaders = { report: readClaudeUsageReport, text: readClaudeUsage },
  readGrok = readGrokUsage,
  readAntigravity = readAntigravityUsage,
): Promise<AgentUsage> {
  if (provider === "claude") return getClaudeUsage(now, readClaude);
  if (provider === "grok") return getGrokUsage(now, readGrok);
  if (provider === "antigravity") return getAntigravityUsage(now, readAntigravity);
  const result: AgentUsage = {
    provider,
    checkedAt: now,
    observedAt: null,
    primary: null,
    weekly: null,
    detail:
      provider === "codex"
        ? "No recent Codex quota report available. Run Codex to refresh its local report."
        : "Account usage is not available for this agent yet.",
  };
  if (provider !== "codex") return result;
  let latest: z.infer<typeof reportSchema> | undefined;
  // A blocked turn ends with a report that names the reason but has no windows,
  // so the reason and the windows can come from different reports.
  let reached: string | null | undefined;
  let reachedAt = 0;
  // Stream recent logs so larger sessions do not block Electron or load into memory.
  async function visit(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      try {
        if (entry.isDirectory()) {
          await visit(path);
          continue;
        }
        if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
        if ((await stat(path)).mtimeMs < now - 7 * 24 * 60 * 60 * 1000) continue;
        const stream = createReadStream(path, { encoding: "utf8" });
        const lines = createInterface({ input: stream, crlfDelay: Infinity });
        try {
          for await (const line of lines) {
            if (!line.includes('"rate_limits"')) continue;
            try {
              const report = reportSchema.safeParse(JSON.parse(line));
              if (!report.success) continue;
              // Out of credits, Codex ends on a report with no windows. The one before it still holds.
              const { primary, secondary } = report.data.payload.rate_limits;
              if (!primary && !secondary) continue;
              const timestamp = Date.parse(report.data.timestamp);
              if (
                !Number.isFinite(timestamp) ||
                timestamp > now ||
                timestamp < now - 7 * 24 * 60 * 60 * 1000
              )
                continue;
              const { primary, secondary, rate_limit_reached_type } =
                report.data.payload.rate_limits;
              if (timestamp >= reachedAt) {
                reached = rate_limit_reached_type;
                reachedAt = timestamp;
              }
              if (!primary && !secondary) continue;
              if (result.observedAt === null || timestamp >= result.observedAt) {
                latest = report.data;
                result.observedAt = timestamp;
              }
            } catch {
              /* Ignore incomplete or malformed JSONL records. */
            }
          }
        } finally {
          lines.close();
          stream.destroy();
        }
      } catch {
        /* A session may disappear or become unreadable during a scan. */
      }
    }
  }
  try {
    await visit(sessionsDir);
  } catch {
    return result;
  }
  const blocked = !reached
    ? ""
    : reached.endsWith("credits_depleted")
      ? "Codex reported that your workspace is out of credits."
      : "Codex reported that you reached your usage limit.";
  if (!latest) {
    if (blocked) result.detail = blocked;
    return result;
  }
  for (const window of [latest.payload.rate_limits.primary, latest.payload.rate_limits.secondary]) {
    if (!window || window.resets_at * 1000 <= now) continue;
    const value = { usedPercent: window.used_percent, resetsAt: window.resets_at * 1000 };
    if (window.window_minutes === 10080) result.weekly = value;
    else if (window.window_minutes === 300) result.primary = value;
  }
  // Codex can block a turn with a little left on paper. Show the fullest window as used up.
  const fullest =
    (result.weekly?.usedPercent ?? -1) > (result.primary?.usedPercent ?? -1)
      ? result.weekly
      : result.primary;
  if (blocked && fullest) fullest.usedPercent = 100;
  result.detail =
    result.primary || result.weekly
      ? "From the official Codex quota report in local session logs."
      : "The last recorded Codex quota window has expired. Run Codex to refresh its report.";
  if (blocked) result.detail = `${blocked} ${result.detail}`;
  return result;
}
