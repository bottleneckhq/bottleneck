import type { Migration } from "../migrate.js";

export const taskTags: Migration = {
  id: 2,
  name: "task-tags",
  sql: `ALTER TABLE tasks ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';`,
};
