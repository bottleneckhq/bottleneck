import type { Migration } from "../migrate.js";

// Older builds treat an archived task's tombstone as permission to delete its work.
export const taskArchive: Migration = {
  id: 7,
  name: "task-archive",
  sql: `UPDATE meta SET value = MAX(CAST(value AS INTEGER), 7) WHERE key = 'min_migration';`,
};
