import { record, string } from "./protocol.js";
import type { CacheObservation } from "./types.js";
function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function claudeObservation(message: Record<string, unknown>): CacheObservation | null {
  const model = string(message["model"]);
  const usage = record(message["usage"]);
  const reads = count(usage["cache_read_input_tokens"]) ?? 0;
  const writes = count(usage["cache_creation_input_tokens"]) ?? 0;
  const contextTokens = (count(usage["input_tokens"]) ?? 0) + reads + writes;
  if (!model || model === "<synthetic>" || !contextTokens || !Number.isSafeInteger(contextTokens))
    return null;
  const creation = record(usage["cache_creation"]);
  const hour = count(creation["ephemeral_1h_input_tokens"]) ?? 0;
  const five = count(creation["ephemeral_5m_input_tokens"]) ?? 0;
  const lifetimeMs =
    writes && hour === writes && !five
      ? 3600000
      : writes && five === writes && !hour
        ? 300000
        : null;
  return { model, contextTokens, reads, writes, lifetimeMs };
}
export function codexObservation(
  last: Record<string, unknown>,
  model: string | null,
): CacheObservation | null {
  const contextTokens = count(last["inputTokens"]);
  const reads = count(last["cachedInputTokens"]);
  if (!contextTokens || (reads !== null && reads > contextTokens)) return null;
  return {
    model,
    contextTokens,
    reads,
    writes: count(last["cacheWriteInputTokens"]),
    lifetimeMs: null,
  };
}
