import type { Migration } from "../migrate.js";

/** Epics no longer have their own branches, verification, or landing. */
export const simpleEpics: Migration = {
  id: 6,
  name: "simple-epics",
  sql: `DROP TABLE epic_device_local;
DROP INDEX tasks_epic_id;
UPDATE meta SET value = MAX(CAST(value AS INTEGER), 6) WHERE key = 'min_migration';`,
};
