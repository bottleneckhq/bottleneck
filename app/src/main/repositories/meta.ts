import { uuidv7 } from "#schema";

import type { Database } from "../db/connection.js";

/** This install's device id, created on first launch. Every record it writes carries it. */
export function getOrCreateDeviceId(db: Database): string {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'device_id'").get();
  if (row) return String(row["value"]);
  const id = uuidv7();
  db.prepare("INSERT INTO meta (key, value) VALUES ('device_id', ?)").run(id);
  return id;
}
