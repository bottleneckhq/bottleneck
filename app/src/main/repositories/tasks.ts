import { taskSchema, type Task, type TaskStatus } from "#schema";

import type { Database } from "../db/connection.js";

const fields = new Set([
  "id",
  "projectId",
  "title",
  "body",
  "status",
  "needsInputReason",
  "provider",
  "model",
  "effortLevel",
  "tags",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "deviceId",
]);

function fromRow(row: Record<string, unknown>): Task {
  return taskSchema.parse({
    ...(JSON.parse(String(row["extra"])) as object),
    id: row["id"],
    projectId: row["project_id"],
    title: row["title"],
    body: row["body"],
    status: row["status"],
    needsInputReason: row["needs_input_reason"],
    provider: row["provider"],
    model: row["model"],
    effortLevel: row["effort_level"],
    tags: JSON.parse(String(row["tags"])),
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
    deletedAt: row["deleted_at"],
    deviceId: row["device_id"],
  });
}

/** Writes participate in the task service's transaction, including events/outbox. */
export function createTasksRepository(db: Database) {
  return {
    list(filter: { projectId?: string; status?: TaskStatus } = {}): Task[] {
      const clauses = ["deleted_at IS NULL"];
      const params: string[] = [];
      if (filter.projectId !== undefined) {
        clauses.push("project_id = ?");
        params.push(filter.projectId);
      }
      if (filter.status !== undefined) {
        clauses.push("status = ?");
        params.push(filter.status);
      }
      return db
        .prepare(`SELECT * FROM tasks WHERE ${clauses.join(" AND ")} ORDER BY created_at, id`)
        .all(...params)
        .map(fromRow);
    },
    get(id: string): Task | null {
      const row = db.prepare("SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL").get(id);
      return row ? fromRow(row) : null;
    },
    save(input: Task): Task {
      const task = taskSchema.parse(input);
      const extra = Object.fromEntries(Object.entries(task).filter(([key]) => !fields.has(key)));
      db.prepare(
        `INSERT INTO tasks (
        id, project_id, title, body, status, needs_input_reason, provider, model, effort_level,
        tags, created_at, updated_at, deleted_at, device_id, extra
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        project_id = excluded.project_id,
        title = excluded.title, body = excluded.body, status = excluded.status,
        needs_input_reason = excluded.needs_input_reason, provider = excluded.provider,
        model = excluded.model, effort_level = excluded.effort_level, tags = excluded.tags,
        updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, extra = excluded.extra`,
      ).run(
        task.id,
        task.projectId,
        task.title,
        task.body,
        task.status,
        task.needsInputReason,
        task.provider,
        task.model,
        task.effortLevel,
        JSON.stringify(task.tags),
        task.createdAt,
        task.updatedAt,
        task.deletedAt,
        task.deviceId,
        JSON.stringify(extra),
      );
      return task;
    },
  };
}

export type TasksRepository = ReturnType<typeof createTasksRepository>;
