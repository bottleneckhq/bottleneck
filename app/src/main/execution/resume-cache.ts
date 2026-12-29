import type { AgentProvider, Run } from "#schema";
import type { ResumeEstimate, ResumeProvider } from "../../shared/ipc.js";
import type { Database } from "../db/connection.js";
import type { CacheObservation } from "../agents/types.js";

const lookup =
  "SELECT * FROM resume_cache_device_local WHERE task_id=? AND device_id=? AND provider=? AND session_id=?";
export function saveCache(
  db: Database,
  run: Pick<Run, "taskId" | "deviceId" | "provider" | "sessionId" | "id">,
  cache: CacheObservation | null,
  now: number,
) {
  if (!run.sessionId) return;
  const key = [run.taskId, run.deviceId, run.provider, run.sessionId];
  let lifetime = cache?.lifetimeMs ?? null;
  if (run.provider === "claude" && cache?.reads && cache.writes === 0) {
    const prior = db.prepare(lookup).get(...key);
    if (prior && prior["model"] === cache.model && typeof prior["lifetime_ms"] === "number")
      lifetime = prior["lifetime_ms"];
  }
  db.prepare(
    `INSERT OR REPLACE INTO resume_cache_device_local
 (task_id,device_id,provider,session_id,run_id,model,observed_at,context_tokens,read_tokens,write_tokens,lifetime_ms)
 VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    ...key,
    run.id,
    cache?.model ?? null,
    now,
    cache?.contextTokens ?? null,
    cache?.reads ?? null,
    cache?.writes ?? null,
    lifetime,
  );
}

const hour = 3_600_000;
/** How long after its last request a provider's prompt cache is probably gone. */
const cacheIdle: Partial<Record<AgentProvider, number>> = {
  // Claude's longest cache lifetime. Shorter ones still wait, so a short break keeps the session.
  claude: hour,
  // Codex reports no lifetime. Its caches usually outlast one idle hour, but not two.
  codex: 2 * hour,
};
/** Below this, resuming costs little more than a new session's own instructions and tools. */
const smallContext = 30_000;

/**
 * When the bot's next message should start a new session rather than send this one's whole context
 * uncached. Null when resuming is cheap, or when the provider's cache can't be judged.
 */
export function freshStartAt(
  db: Database,
  taskId: string,
  deviceId: string,
  provider: AgentProvider,
  sessionId: string | null,
): number | null {
  const idle = cacheIdle[provider];
  const row =
    idle && sessionId ? db.prepare(lookup).get(taskId, deviceId, provider, sessionId) : undefined;
  if (!idle || !row || Number(row["context_tokens"]) < smallContext) return null;
  return Number(row["observed_at"]) + idle;
}

// A compacted session has a row with no context. Only absent rows need legacy lookup.
export function savedCache(
  db: Database,
  taskId: string,
  deviceId: string,
  provider: ResumeProvider,
  sessionId: string,
): ResumeEstimate["cache"] | null | undefined {
  const row = db.prepare(lookup).get(taskId, deviceId, provider, sessionId);
  if (!row) return undefined;
  const contextTokens = Number(row["context_tokens"]);
  if (!contextTokens) return null;
  const observedAt = Number(row["observed_at"]);
  if (provider === "codex")
    return {
      contextTokens,
      observedAt,
      cachedTokens: row["read_tokens"] === null ? null : Number(row["read_tokens"]),
      expiresAt: null,
    };
  return {
    contextTokens,
    recacheTokens: Number(row["read_tokens"]) + Number(row["write_tokens"]),
    expiresAt: row["lifetime_ms"] ? observedAt + Number(row["lifetime_ms"]) : null,
  };
}
