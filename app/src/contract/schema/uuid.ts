import { v7 } from "uuid";
import { z } from "zod";

/** 48-bit Unix millisecond timestamp, the width stored in a UUIDv7. */
const MAX_TIMESTAMP = 0xffffffffffff;

/**
 * UUIDv7. Calls without a timestamp are monotonic, including inside one
 * millisecond. A passed timestamp is encoded as-is and does not move that
 * counter (used by tests and imports).
 */
export function uuidv7(timestampMs?: number): string {
  if (timestampMs === undefined) {
    return v7();
  }
  if (!Number.isInteger(timestampMs) || timestampMs < 0 || timestampMs > MAX_TIMESTAMP) {
    throw new Error("uuidv7 timestamp must be a non-negative integer fitting in 48 bits");
  }
  return v7({ msecs: timestampMs });
}

/** Reads the Unix millisecond timestamp embedded in a UUIDv7. */
export function uuidv7Timestamp(id: string): number {
  const parsed = uuidV7Schema.safeParse(id);
  if (!parsed.success) {
    throw new Error("Expected a UUIDv7");
  }
  return Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}

export const uuidV7Schema = z.uuidv7();
