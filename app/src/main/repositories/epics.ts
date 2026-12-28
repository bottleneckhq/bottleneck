import { epicSchema, type Epic } from "#schema";

import { transaction, type Database } from "../db/connection.js";

const KNOWN = new Set([
  "id",
  "projectId",
  "title",
  "body",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "deviceId",
]);

function fromRow(row: Record<string, unknown>): Epic {
  return epicSchema.parse({
    ...(JSON.parse(String(row["extra"])) as object),
    id: row["id"],
    projectId: row["project_id"],
    title: row["title"],
    body: row["body"],
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
    deletedAt: row["deleted_at"],
    deviceId: row["device_id"],
  });
}

export function createEpicsRepository(db: Database) {
  return {
    /** Oldest first. */
    list(filter: { projectId?: string } = {}): Epic[] {
      return db
        .prepare(
          "SELECT * FROM epics WHERE deleted_at IS NULL AND project_id = COALESCE(?, project_id) ORDER BY created_at, id",
        )
        .all(filter.projectId ?? null)
        .map(fromRow);
    },
    get(id: string): Epic | null {
      const row = db.prepare("SELECT * FROM epics WHERE id = ? AND deleted_at IS NULL").get(id);
      return row ? fromRow(row) : null;
    },
    save(input: Epic): Epic {
      const epic = epicSchema.parse(input);
      const extra = Object.fromEntries(Object.entries(epic).filter(([key]) => !KNOWN.has(key)));
      return transaction(db, () => {
        db.prepare(
          `INSERT INTO epics (id, project_id, title, body, created_at, updated_at, deleted_at, device_id, extra)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, title = excluded.title,
             body = excluded.body, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
             extra = excluded.extra`,
        ).run(
          epic.id,
          epic.projectId,
          epic.title,
          epic.body,
          epic.createdAt,
          epic.updatedAt,
          epic.deletedAt,
          epic.deviceId,
          JSON.stringify(extra),
        );
        db.prepare(
          "INSERT INTO change_log (entity, entity_id, changed_at) VALUES ('epic', ?, ?)",
        ).run(epic.id, epic.updatedAt);
        return epic;
      });
    },
  };
}
