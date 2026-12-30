import type { Database } from "../db/connection.js";

/** A run's start event is the durable cursor for messages included in its turn. */
export function lastStart(db: Database, taskId: string) {
  return db
    .prepare(
      "SELECT id, run_id, data FROM events WHERE task_id = ? AND kind = 'run.started' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
    )
    .get(taskId);
}

/** Whether a turn ran in a session of its own, apart from the task's, such as to resolve a merge. */
const separateRun = "json_extract(data, '$.separate') = 1";

/** The latest turn in the task's own sessions. */
export function lastOwnStart(db: Database, taskId: string) {
  return db
    .prepare(
      `SELECT id, run_id, data FROM events WHERE task_id = ? AND kind = 'run.started' AND deleted_at IS NULL AND ${separateRun} IS NOT 1 ORDER BY id DESC LIMIT 1`,
    )
    .get(taskId);
}

/** The runs whose sessions the task doesn't continue. */
export function separateRunIds(db: Database, taskId: string): Set<string> {
  return new Set(
    db
      .prepare(
        `SELECT run_id FROM events WHERE task_id = ? AND kind = 'run.started' AND deleted_at IS NULL AND ${separateRun}`,
      )
      .all(taskId)
      .map((row) => String(row["run_id"])),
  );
}

/**
 * A task's images: those sent with the original prompt, those sent with replies after an event, or
 * both. Every reply comes after an empty `afterId`.
 */
export function taskAttachments(
  db: Database,
  taskId: string,
  { original, afterId }: { original: boolean; afterId: string | null },
): string[] {
  return db
    .prepare(
      `SELECT id FROM artifacts WHERE task_id = ? AND kind = 'attachment' AND deleted_at IS NULL
       AND ((? AND json_extract(data, '$.eventId') IS NULL) OR json_extract(data, '$.eventId') > ?)
       ORDER BY id`,
    )
    .all(taskId, original ? 1 : 0, afterId)
    .map((row) => String(row["id"]));
}
