import { runSchema, type Run } from "#schema";

import type { Database } from "../db/connection.js";

const fields = new Set([
  "id",
  "taskId",
  "provider",
  "model",
  "effort",
  "sessionId",
  "costUsd",
  "tokens",
  "timing",
  "status",
  "exitReason",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "deviceId",
]);

function fromRow(row: Record<string, unknown>): Run {
  return runSchema.parse({
    ...(JSON.parse(String(row["extra"])) as object),
    id: row["id"],
    taskId: row["task_id"],
    provider: row["provider"],
    model: row["model"],
    effort: JSON.parse(String(row["effort"])) as unknown,
    sessionId: row["session_id"],
    costUsd: row["cost_usd"],
    tokens: row["tokens"] === null ? null : (JSON.parse(String(row["tokens"])) as unknown),
    timing: { startedAt: row["started_at"], finishedAt: row["finished_at"] },
    status: row["status"],
    exitReason: row["exit_reason"],
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
    deletedAt: row["deleted_at"],
    deviceId: row["device_id"],
  });
}

export function createRunsRepository(db: Database) {
  function list(input: { taskId?: string; activeOnly?: boolean } = {}): Run[] {
    return db
      .prepare(
        `SELECT * FROM runs WHERE deleted_at IS NULL${input.taskId ? " AND task_id = ?" : ""}${input.activeOnly ? " AND status != 'exited'" : ""} ORDER BY created_at, id`,
      )
      .all(...(input.taskId ? [input.taskId] : []))
      .map(fromRow);
  }
  return {
    list,
    get(id: string): Run | null {
      const row = db.prepare("SELECT * FROM runs WHERE id = ? AND deleted_at IS NULL").get(id);
      return row ? fromRow(row) : null;
    },
    save(input: Run): Run {
      const run = runSchema.parse(input);
      const extra = Object.fromEntries(Object.entries(run).filter(([key]) => !fields.has(key)));
      db.prepare(
        `INSERT INTO runs
        (id, task_id, provider, model, effort, session_id, cost_usd, tokens, started_at, finished_at,
         status, exit_reason, created_at, updated_at, deleted_at, device_id, extra)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET model = excluded.model, effort = excluded.effort,
          session_id = excluded.session_id, cost_usd = excluded.cost_usd, tokens = excluded.tokens,
          started_at = excluded.started_at, finished_at = excluded.finished_at, status = excluded.status,
          exit_reason = excluded.exit_reason, updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at, extra = excluded.extra`,
      ).run(
        run.id,
        run.taskId,
        run.provider,
        run.model,
        JSON.stringify(run.effort),
        run.sessionId,
        run.costUsd,
        run.tokens === null ? null : JSON.stringify(run.tokens),
        run.timing.startedAt,
        run.timing.finishedAt,
        run.status,
        run.exitReason,
        run.createdAt,
        run.updatedAt,
        run.deletedAt,
        run.deviceId,
        JSON.stringify(extra),
      );
      return run;
    },
  };
}
export type RunsRepository = ReturnType<typeof createRunsRepository>;
