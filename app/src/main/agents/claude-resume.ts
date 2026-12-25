import { claudeObservation } from "./cache.js";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { ClaudeCacheEstimate } from "../../shared/ipc.js";
import { record, string } from "./protocol.js";

const transcriptReadLimit = 4 * 1024 * 1024;
const sessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Last main-conversation request, never the aggregate usage of a run. */
function estimate(transcript: string, sessionId: string): ClaudeCacheEstimate | null {
  let cache: ClaudeCacheEstimate | null = null;
  let lastResponse = 0;
  let model = "";
  for (const line of transcript.split("\n").reverse()) {
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = record(JSON.parse(line));
    } catch {
      // A writer can leave an incomplete final line while we read the file.
      continue;
    }
    if (entry["sessionId"] !== sessionId || entry["isSidechain"] === true) continue;
    if (entry["subtype"] === "compact_boundary" || entry["isCompactSummary"] === true) break;
    if (entry["type"] !== "assistant") continue;
    const message = record(entry["message"]);
    const responseModel = string(message["model"]);
    if (responseModel === "<synthetic>" || entry["isApiErrorMessage"] === true) continue;
    if (!responseModel || (model && model !== responseModel)) break;
    const observation = claudeObservation(message);
    if (!observation) break;
    const { contextTokens, lifetimeMs } = observation;
    const reads = observation.reads ?? 0;
    const writes = observation.writes ?? 0;
    if (!cache) {
      lastResponse = Date.parse(string(entry["timestamp"]));
      model = responseModel;
      cache = { contextTokens, recacheTokens: reads + writes, expiresAt: null };
      if (!cache.recacheTokens || !Number.isFinite(lastResponse)) break;
    }
    // A cache hit extends the lifetime. On a read-only response, look back to the last write
    // for the lifetime rather than assuming every session uses the subscription default.
    if (writes || !reads) {
      if (lifetimeMs) cache.expiresAt = lastResponse + lifetimeMs;
      break;
    }
  }
  return cache;
}

/** The end of the named session, including older tasks whose worktree has been removed. */
async function readTranscript(
  sessionId: string,
  cwd: string | null,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (!sessionIdPattern.test(sessionId)) return null;
  const root = join(env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"), "projects");
  const preferred = env["CLAUDE_CODE_PROJECT_DIR_NAME"] || cwd?.replace(/[^a-z0-9]/gi, "-");
  try {
    const directories = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    if (preferred && directories.includes(preferred)) {
      directories.splice(directories.indexOf(preferred), 1);
      directories.unshift(preferred);
    }
    let match: string | null = null;
    let found = false;
    for (const directory of directories) {
      const file = await open(
        join(root, directory, `${sessionId}.jsonl`),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      ).catch(() => null);
      if (!file) continue;
      try {
        const stat = await file.stat();
        if (!stat.isFile()) continue;
        if (found) return null; // An ambiguous copy outside the expected project is unsafe to guess.
        found = true;
        const start = Math.max(0, stat.size - transcriptReadLimit);
        const buffer = Buffer.alloc(stat.size - start);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
        const data = buffer.toString("utf8", 0, bytesRead);
        const firstLine = start ? data.indexOf("\n") : -1;
        match = start && firstLine === -1 ? null : data.slice(firstLine + 1);
        if (directory === preferred) return match;
      } finally {
        await file.close();
      }
    }
    return match;
  } catch {
    return null;
  }
}

export async function readClaudeCacheEstimate(
  sessionId: string,
  cwd: string | null,
  env = process.env,
): Promise<ClaudeCacheEstimate | null> {
  const transcript = await readTranscript(sessionId, cwd, env);
  return transcript === null ? null : estimate(transcript, sessionId);
}

/** The model behind the session's last main-conversation response. */
export async function readClaudeModel(
  sessionId: string,
  cwd: string | null,
  env = process.env,
): Promise<string | null> {
  const transcript = await readTranscript(sessionId, cwd, env);
  for (const line of transcript?.split("\n").reverse() ?? []) {
    if (!line.includes('"assistant"')) continue;
    try {
      const entry = record(JSON.parse(line));
      if (
        entry["type"] !== "assistant" ||
        entry["sessionId"] !== sessionId ||
        entry["isSidechain"] === true ||
        entry["isApiErrorMessage"] === true
      )
        continue;
      const model = string(record(entry["message"])["model"]);
      if (model && model !== "<synthetic>") return model;
    } catch {
      // A writer can leave an incomplete final line while we read the file.
    }
  }
  return null;
}
