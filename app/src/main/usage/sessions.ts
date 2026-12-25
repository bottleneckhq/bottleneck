import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { AgentProvider } from "#schema";

/** One model response, with each token in exactly one of the four counts. */
export interface UsageEntry {
  /** The same response can be copied into another session's log, and counts once. */
  id: string;
  provider: AgentProvider;
  session: string;
  at: number;
  model: string;
  /** The provider's ID on models.dev. */
  vendor: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** The part of `cacheWrite` kept for an hour, which Claude charges more for. */
  hourCacheWrite: number;
  output: number;
  /** Claude's fast mode, which costs twice as much. */
  fast: boolean;
}

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {};
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Parses the lines containing any marker, without decoding the rest of a large log. */
function* markedLines(log: Buffer, markers: readonly string[]): Generator<Fields> {
  for (let start = 0; start < log.length;) {
    const newline = log.indexOf(10, start);
    const end = newline === -1 ? log.length : newline;
    const line = log.subarray(start, end);
    start = end + 1;
    if (!markers.some((marker) => line.includes(marker))) continue;
    try {
      yield fields(JSON.parse(line.toString("utf8")));
    } catch {
      /* A session in progress can end with a partial line. */
    }
  }
}

/** Claude writes one line per content block, each repeating the response's usage. */
export function parseClaudeLog(log: Buffer): UsageEntry[] {
  const entries = new Map<string, UsageEntry>();
  for (const line of markedLines(log, ['"usage"'])) {
    if (line["type"] !== "assistant") continue;
    const message = fields(line["message"]);
    const usage = fields(message["usage"]);
    const at = Date.parse(text(line["timestamp"]));
    const model = text(message["model"]);
    // Claude Code writes its own notices as a "<synthetic>" model.
    if (!Number.isFinite(at) || !model || model.startsWith("<")) continue;
    const id = `claude:${text(message["id"])}:${text(line["requestId"])}`;
    const cacheWrite = count(usage["cache_creation_input_tokens"]);
    const hour = count(fields(usage["cache_creation"])["ephemeral_1h_input_tokens"]);
    entries.set(id, {
      id,
      provider: "claude",
      session: text(line["sessionId"]),
      at: entries.get(id)?.at ?? at,
      model,
      vendor: "anthropic",
      input: count(usage["input_tokens"]),
      cacheRead: count(usage["cache_read_input_tokens"]),
      cacheWrite,
      hourCacheWrite: Math.min(hour, cacheWrite),
      output: count(usage["output_tokens"]),
      fast: usage["speed"] === "fast",
    });
  }
  return [...entries.values()];
}

/** Codex reports each response's usage beside the thread's running total. */
export function parseCodexLog(log: Buffer): UsageEntry[] {
  const entries: UsageEntry[] = [];
  let session = "";
  let model = "unknown";
  let vendor = "openai";
  let total = 0;
  for (const line of markedLines(log, ['"session_meta"', '"turn_context"', '"token_count"'])) {
    const payload = fields(line["payload"]);
    if (line["type"] === "session_meta") {
      session ||= text(payload["id"]);
      vendor = text(payload["model_provider"]) || vendor;
    } else if (line["type"] === "turn_context") model = text(payload["model"]) || model;
    if (line["type"] !== "event_msg" || payload["type"] !== "token_count") continue;
    const info = fields(payload["info"]);
    const running = count(fields(info["total_token_usage"])["total_tokens"]);
    const at = Date.parse(text(line["timestamp"]));
    // A quota update repeats the last response, leaving the total unchanged.
    if (!running || running === total || !Number.isFinite(at)) continue;
    total = running;
    const usage = fields(info["last_token_usage"]);
    // Codex counts cached tokens as part of the input.
    const cacheRead = count(usage["cached_input_tokens"]);
    const cacheWrite = count(usage["cache_write_input_tokens"]);
    entries.push({
      id: `codex:${at}:${running}`,
      provider: "codex",
      session,
      at,
      model,
      vendor,
      input: Math.max(0, count(usage["input_tokens"]) - cacheRead - cacheWrite),
      cacheRead,
      cacheWrite,
      hourCacheWrite: 0,
      output: count(usage["output_tokens"]),
      fast: false,
    });
  }
  return entries;
}

function readOpenCode(path: string, since: number): UsageEntry[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT m.id, COALESCE(s.parent_id, s.id) AS session, m.time_created AS at, m.data
         FROM session_message m JOIN session_v2 s ON s.id = m.session_id
         WHERE m.type = 'assistant' AND m.time_created >= ?`,
      )
      .all(since);
    return rows.flatMap((row): UsageEntry[] => {
      let data: Fields;
      try {
        data = fields(JSON.parse(text(row["data"])));
      } catch {
        return [];
      }
      const model = fields(data["model"]);
      const tokens = fields(data["tokens"]);
      const cache = fields(tokens["cache"]);
      return [
        {
          id: `opencode:${text(row["id"])}`,
          provider: "opencode",
          session: text(row["session"]),
          at: count(row["at"]),
          model: text(model["id"]) || "unknown",
          vendor: text(model["providerID"]),
          input: count(tokens["input"]),
          cacheRead: count(cache["read"]),
          cacheWrite: count(cache["write"]),
          hourCacheWrite: 0,
          output: count(tokens["output"]) + count(tokens["reasoning"]),
          fast: false,
        },
      ];
    });
  } finally {
    db.close();
  }
}

const missing = (error: unknown) => fields(error)["code"] === "ENOENT";

export interface SessionUsage {
  entries: UsageEntry[];
  unreadable: AgentProvider[];
}

/**
 * Reads usage from the logs Claude Code, Codex, and OpenCode keep on this device. Nothing is
 * written to them, and only token counts, models, times, and session IDs are kept.
 */
export function createSessionReader(env: NodeJS.ProcessEnv = process.env) {
  /** Parsed logs, so reopening the report reads only the sessions that changed. */
  const parsed = new Map<
    string,
    { size: number; modifiedAt: number; entries: Promise<UsageEntry[]> }
  >();

  async function readLogs(root: string, since: number, parse: (log: Buffer) => UsageEntry[]) {
    const files = await readdir(root, { recursive: true, withFileTypes: true });
    const entries: UsageEntry[] = [];
    // One at a time, so a long history is never all in memory.
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
      const path = join(file.parentPath, file.name);
      try {
        const { size, mtimeMs } = await stat(path);
        if (mtimeMs < since) continue;
        let log = parsed.get(path);
        if (log?.size !== size || log.modifiedAt !== mtimeMs) {
          log = { size, modifiedAt: mtimeMs, entries: readFile(path).then(parse) };
          parsed.set(path, log);
        }
        for (const entry of await log.entries) entries.push(entry);
      } catch (error) {
        parsed.delete(path);
        // An agent can delete an old session during the scan.
        if (!missing(error)) throw error;
      }
    }
    return entries;
  }

  return async function read(since: number): Promise<SessionUsage> {
    const claude = join(env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"), "projects");
    const codex = join(env["CODEX_HOME"] || join(homedir(), ".codex"), "sessions");
    const openCode = join(
      env["XDG_DATA_HOME"] || join(homedir(), ".local", "share"),
      "opencode",
      "opencode.db",
    );
    const sources: [AgentProvider, () => Promise<UsageEntry[]>][] = [
      ["claude", () => readLogs(claude, since, parseClaudeLog)],
      ["codex", () => readLogs(codex, since, parseCodexLog)],
      ["opencode", () => stat(openCode).then(() => readOpenCode(openCode, since))],
    ];
    const seen = new Set<string>();
    const result: SessionUsage = { entries: [], unreadable: [] };
    for (const [provider, load] of sources) {
      try {
        for (const entry of await load()) {
          if (entry.at < since || seen.has(entry.id)) continue;
          seen.add(entry.id);
          result.entries.push(entry);
        }
      } catch (error) {
        // An agent that was never used here has no logs, which is not a failure.
        if (!missing(error)) result.unreadable.push(provider);
      }
    }
    return result;
  };
}
