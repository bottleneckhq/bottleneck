import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { CodexCacheEstimate } from "../../shared/ipc.js";
import { codexObservation } from "./cache.js";
import { record, string } from "./protocol.js";

/** Older runs have no local snapshot. Read only the exact thread's rollout tail. */
export async function readCodexCacheEstimate(
  sessionId: string,
  root = join(process.env["CODEX_HOME"] || join(homedir(), ".codex"), "sessions"),
): Promise<CodexCacheEstimate | null> {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId)) return null;
  try {
    const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter(
      (file) =>
        file.isFile() &&
        file.name.startsWith("rollout-") &&
        file.name.endsWith(`-${sessionId}.jsonl`),
    );
    const file = files[0];
    if (!file || files.length !== 1) return null;
    const handle = await open(
      join(file.parentPath, file.name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return null;
      const length = Math.min(stat.size, 4 * 1024 * 1024);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, stat.size - length);
      const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
      if (length < stat.size) lines.shift();
      for (const line of lines.reverse()) {
        let entry;
        try {
          entry = record(JSON.parse(line));
        } catch {
          continue;
        }
        const payload = record(entry["payload"]);
        if (entry["type"] === "compacted" || payload["type"] === "context_compacted") return null;
        if (entry["type"] !== "event_msg" || payload["type"] !== "token_count") continue;
        const last = record(record(payload["info"])["last_token_usage"]);
        const observation = codexObservation(
          { inputTokens: last["input_tokens"], cachedInputTokens: last["cached_input_tokens"] },
          null,
        );
        if (!observation) continue;
        const observedAt = Date.parse(string(entry["timestamp"]));
        return {
          contextTokens: observation.contextTokens,
          cachedTokens: Number.isFinite(observedAt) ? observation.reads : null,
          observedAt: Number.isFinite(observedAt) ? observedAt : 0,
          expiresAt: null,
        };
      }
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  return null;
}
