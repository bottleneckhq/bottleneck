import { eventSchema, type Event } from "#schema";

import type { Database } from "../db/connection.js";

const fields = new Set([
  "id",
  "taskId",
  "runId",
  "kind",
  "message",
  "data",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "deviceId",
]);

function fromRow(row: Record<string, unknown>): Event {
  return eventSchema.parse({
    ...(JSON.parse(String(row["extra"])) as object),
    id: row["id"],
    taskId: row["task_id"],
    runId: row["run_id"],
    kind: row["kind"],
    message: row["message"],
    data: JSON.parse(String(row["data"])) as unknown,
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
    deletedAt: row["deleted_at"],
    deviceId: row["device_id"],
  });
}

export function createEventsRepository(db: Database) {
  return {
    list(input: {
      taskId: string;
      afterId?: string;
      beforeId?: string;
      order?: "asc" | "desc";
      limit?: number;
    }): Event[] {
      const after = input.afterId === undefined ? "" : " AND id > ?";
      const before = input.beforeId === undefined ? "" : " AND id < ?";
      const order = input.order === "desc" ? "DESC" : "ASC";
      const parameters: (string | number)[] = [input.taskId];
      if (input.afterId !== undefined) parameters.push(input.afterId);
      if (input.beforeId !== undefined) parameters.push(input.beforeId);
      parameters.push(input.limit ?? 100);
      return db
        .prepare(
          `SELECT * FROM events WHERE task_id = ? AND deleted_at IS NULL${after}${before}
        ORDER BY id ${order} LIMIT ?`,
        )
        .all(...parameters)
        .map(fromRow);
    },
    /** Every event of these kinds, oldest first. */
    listKinds(taskId: string, kinds: readonly string[]): Event[] {
      return db
        .prepare(
          `SELECT * FROM events WHERE task_id = ? AND deleted_at IS NULL
           AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY id`,
        )
        .all(taskId, ...kinds)
        .map(fromRow);
    },
    get(id: string): Event | null {
      const row = db.prepare("SELECT * FROM events WHERE id = ? AND deleted_at IS NULL").get(id);
      return row ? fromRow(row) : null;
    },
    insert(input: Event): Event {
      const event = eventSchema.parse(input);
      const extra = Object.fromEntries(Object.entries(event).filter(([key]) => !fields.has(key)));
      db.prepare(
        `INSERT INTO events
        (id, task_id, run_id, kind, message, data, created_at, updated_at, deleted_at, device_id, extra)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        event.id,
        event.taskId,
        event.runId,
        event.kind,
        event.message,
        JSON.stringify(event.data),
        event.createdAt,
        event.updatedAt,
        event.deletedAt,
        event.deviceId,
        JSON.stringify(extra),
      );
      return event;
    },
  };
}

export type EventsRepository = ReturnType<typeof createEventsRepository>;
