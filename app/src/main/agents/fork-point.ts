import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { record, string } from "./protocol.js";

const sessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The session's own log, or null when there isn't exactly one. */
async function sessionLog(
  provider: "claude" | "codex",
  sessionId: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (!sessionIdPattern.test(sessionId)) return null;
  const root =
    provider === "claude"
      ? join(env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"), "projects")
      : join(env["CODEX_HOME"] || join(homedir(), ".codex"), "sessions");
  const files: string[] = [];
  // Claude keeps a folder of sessions for each project, and Codex one for each day.
  if (provider === "claude")
    for (const project of await readdir(root)) {
      const names = await readdir(join(root, project)).catch((): string[] => []);
      if (names.includes(`${sessionId}.jsonl`))
        files.push(join(root, project, `${sessionId}.jsonl`));
    }
  else
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true }))
      if (entry.name.startsWith("rollout-") && entry.name.endsWith(`-${sessionId}.jsonl`))
        files.push(join(entry.parentPath, entry.name));
  return files.length === 1 ? files[0]! : null;
}

/**
 * Where to cut a copy of a session so that it ends with the response finished at `at`: Claude's
 * last message by then, or Codex's last turn. Null when the session can't be copied from there,
 * because its log is gone or Claude has since compacted it.
 */
export async function findForkPoint(
  provider: "claude" | "codex",
  sessionId: string,
  at: number,
  env = process.env,
): Promise<string | null> {
  const path = await sessionLog(provider, sessionId, env).catch(() => null);
  if (!path) return null;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!file) return null;
  let point: string | null = null;
  try {
    // Sessions can be large, so only lines that could matter are parsed.
    for await (const line of createInterface({ input: file.createReadStream() })) {
      if (
        !(provider === "claude"
          ? line.includes('"assistant"') || line.includes('"compact_boundary"')
          : line.includes('"task_started"'))
      )
        continue;
      let entry;
      try {
        entry = record(JSON.parse(line));
      } catch {
        // A writer can leave an incomplete final line while we read the file.
        continue;
      }
      const late = !(Date.parse(string(entry["timestamp"])) <= at);
      if (provider === "codex") {
        const payload = record(entry["payload"]);
        if (entry["type"] === "event_msg" && payload["type"] === "task_started" && !late)
          point = string(payload["turn_id"]) || point;
      } else if (entry["isSidechain"] !== true) {
        // Claude only loads what follows its last compaction.
        if (entry["subtype"] === "compact_boundary" && late) return null;
        if (entry["type"] === "assistant" && !late) point = string(entry["uuid"]) || point;
      }
    }
  } catch {
    return null;
  }
  return point;
}
