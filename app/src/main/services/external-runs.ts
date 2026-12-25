import { uuidv7, type Run, type Task } from "#schema";

import type { Database } from "../db/connection.js";
import { createEventsRepository } from "../repositories/events.js";
import { createRunsRepository } from "../repositories/runs.js";

/** A turn in a session outside the app, recorded by the Bottleneck CLI. */
export const isExternal = (run: Run): boolean => run.origin === "external";

/**
 * Ends a terminal turn that is stopped at a question or permission prompt, so a reply from the app
 * can continue the session instead. The terminal keeps showing its prompt until it's closed or the
 * CLI reopens it. A turn that is still working is left to finish.
 */
export function continueFromTerminal(db: Database, task: Task, deviceId: string, now: number) {
  // Codex keeps working after it asks a question, so that turn ends by itself.
  if (task.provider === "codex" && task.needsInputReason === "question") return;
  const runs = createRunsRepository(db);
  const run = runs.list({ taskId: task.id, activeOnly: true }).at(-1);
  if (!run || !isExternal(run) || run.status !== "needs_input") return;
  const timestamp = Math.max(now, run.updatedAt + 1);
  runs.save({
    ...run,
    status: "exited",
    exitReason: "cancelled",
    timing: { ...run.timing, finishedAt: timestamp },
    updatedAt: timestamp,
  });
  const event = createEventsRepository(db).insert({
    id: uuidv7(),
    taskId: task.id,
    runId: run.id,
    kind: "run.exited",
    message: "Continued in the desktop app.",
    data: {},
    createdAt: timestamp,
    updatedAt: timestamp,
    deletedAt: null,
    deviceId,
  });
  const log = db.prepare("INSERT INTO change_log (entity, entity_id, changed_at) VALUES (?, ?, ?)");
  log.run("run", run.id, timestamp);
  log.run("event", event.id, timestamp);
  db.prepare("DELETE FROM meta WHERE key = ?").run(`execution.process.${run.id}`);
}

/**
 * Tasks with a reply sent from the app during a terminal turn that has since ended. Only a reply
 * that hasn't been queued since then counts, so stopping or failing to send it isn't undone.
 */
export function repliesAfterTerminal(db: Database): string[] {
  return db
    .prepare(
      `SELECT t.id FROM tasks t
       JOIN runs r ON r.id = (SELECT id FROM runs WHERE task_id = t.id AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1)
       JOIN events started ON started.task_id = t.id AND started.run_id = r.id AND started.kind = 'run.started'
       JOIN events ended ON ended.task_id = t.id AND ended.run_id = r.id AND ended.kind = 'run.exited'
       WHERE t.deleted_at IS NULL AND t.status IN ('needs_input', 'pending_approval')
         AND r.status = 'exited' AND json_extract(r.extra, '$.origin') = 'external'
         AND EXISTS (SELECT 1 FROM events WHERE task_id = t.id AND deleted_at IS NULL AND run_id IS NULL
           AND kind = 'user.message' AND id > started.id AND id < ended.id)
         AND NOT EXISTS (SELECT 1 FROM events WHERE task_id = t.id AND id > ended.id
           AND kind = 'task.status_changed' AND json_extract(data, '$.to') = 'queued')`,
    )
    .all()
    .map((row) => String(row["id"]));
}
