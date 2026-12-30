import type { Migration } from "../migrate.js";

// Older builds would start a forked task without the conversation it was forked from.
export const taskForks: Migration = {
  id: 11,
  name: "task-forks",
  sql: `UPDATE meta SET value = MAX(CAST(value AS INTEGER), 11) WHERE key = 'min_migration';`,
};
