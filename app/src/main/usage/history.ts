import type { operations } from "#api";
import type { AgentProvider } from "#schema";
import type { z } from "zod";

import { transaction, type Database } from "../db/connection.js";

type Usage = z.infer<(typeof operations)["usage.report"]["output"]>["usage"][number];

/** One session's use of one model in one hour. */
export interface HourUsage extends Pick<Usage, "tokens" | "cost"> {
  /** When the local hour starts. */
  hour: number;
  provider: AgentProvider;
  session: string;
  /** The model's provider on models.dev. */
  vendor: string;
  model: string;
}

export interface UsageHistory {
  /**
   * Combines what the logs hold with what was saved, both from `since`, and saves what is new.
   * `since` must start an hour, or part of that hour's logs would look deleted.
   * `saved` is false if saving failed.
   */
  merge: (logged: readonly HourUsage[], since: number) => { rows: HourUsage[]; saved: boolean };
  /** Everything logged before this hour was saved. Null before the first complete save. */
  savedThrough: () => number | null;
  setSavedThrough: (hour: number) => void;
}

const savedThroughKey = "usage.saved_through";

const rowKey = (row: HourUsage) => [row.session, row.vendor, row.model].join("\n");
const totalTokens = (rows: readonly HourUsage[]) =>
  rows.reduce(
    (sum, { tokens }) => sum + tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output,
    0,
  );
const figures = ({ tokens, cost }: HourUsage) =>
  [
    tokens.input,
    tokens.cacheRead,
    tokens.cacheWrite,
    tokens.output,
    cost?.input ?? null,
    cost?.cacheRead ?? null,
    cost?.cacheWrite ?? null,
    cost?.output ?? null,
    cost?.cacheSavings ?? null,
  ] as const;

/** Rows by agent and hour, then by session and model. */
function byHour(rows: readonly HourUsage[]): Map<string, Map<string, HourUsage>> {
  const hours = new Map<string, Map<string, HourUsage>>();
  for (const row of rows) {
    const key = `${row.provider}\n${row.hour}`;
    const hour = hours.get(key) ?? new Map<string, HourUsage>();
    hours.set(key, hour.set(rowKey(row), row));
  }
  return hours;
}

/** Usage totals that outlast the session logs they came from. Stays on this device. */
export function createUsageHistory(db: Database, deviceId: string): UsageHistory {
  const select = db.prepare("SELECT * FROM usage_device_local WHERE device_id = ? AND hour >= ?");
  const clear = db.prepare(
    "DELETE FROM usage_device_local WHERE device_id = ? AND hour = ? AND provider = ?",
  );
  const insert = db.prepare(
    `INSERT INTO usage_device_local (device_id, hour, provider, session_id, vendor, model,
      input_tokens, cache_read_tokens, cache_write_tokens, output_tokens,
      input_cost, cache_read_cost, cache_write_cost, output_cost, cache_savings)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const read = (since: number): HourUsage[] =>
    select.all(deviceId, since).map((row) => ({
      hour: Number(row["hour"]),
      provider: row["provider"] as AgentProvider,
      session: String(row["session_id"]),
      vendor: String(row["vendor"]),
      model: String(row["model"]),
      tokens: {
        input: Number(row["input_tokens"]),
        cacheRead: Number(row["cache_read_tokens"]),
        cacheWrite: Number(row["cache_write_tokens"]),
        output: Number(row["output_tokens"]),
      },
      cost:
        row["input_cost"] === null
          ? null
          : {
              input: Number(row["input_cost"]),
              cacheRead: Number(row["cache_read_cost"]),
              cacheWrite: Number(row["cache_write_cost"]),
              output: Number(row["output_cost"]),
              cacheSavings: Number(row["cache_savings"]),
            },
    }));

  return {
    merge(logged, since) {
      const hours = byHour(read(since));
      const changed: HourUsage[][] = [];
      let written = true;
      for (const [key, rows] of byHour(logged)) {
        const saved = hours.get(key);
        // An agent's hour comes whole from one source. Agents delete logs a session at a time and
        // can copy responses into a later session's log, so adding the two could count some twice.
        if (saved && totalTokens([...saved.values()]) > totalTokens([...rows.values()])) continue;
        // Offline, a model can lose the price it had.
        for (const [id, row] of rows)
          rows.set(id, { ...row, cost: row.cost ?? saved?.get(id)?.cost ?? null });
        hours.set(key, rows);
        const same =
          saved?.size === rows.size &&
          [...rows].every(([id, row]) => {
            const before = saved.get(id);
            return before && figures(before).join() === figures(row).join();
          });
        if (!same) changed.push([...rows.values()]);
      }
      if (changed.length > 0)
        try {
          transaction(db, () => {
            for (const rows of changed) {
              clear.run(deviceId, rows[0]!.hour, rows[0]!.provider);
              for (const row of rows)
                insert.run(
                  deviceId,
                  row.hour,
                  row.provider,
                  row.session,
                  row.vendor,
                  row.model,
                  ...figures(row),
                );
            }
          });
        } catch (error) {
          // The report is still right without it, and the next one tries again.
          console.error("Could not save usage totals", error);
          written = false;
        }
      return {
        rows: [...hours.values()].flatMap((rows) => [...rows.values()]),
        saved: written,
      };
    },
    savedThrough() {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(savedThroughKey);
      return row ? Number(row["value"]) : null;
    },
    setSavedThrough(hour) {
      db.prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).run(savedThroughKey, String(hour));
    },
  };
}
