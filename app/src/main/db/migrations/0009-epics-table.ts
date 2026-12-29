import type { Migration } from "../migrate.js";

/**
 * Epics were stored as marked tasks. They move to their own table with the same IDs, so tasks'
 * `epicId` still finds them. Everything that references the old rows is deleted first: normally
 * only events, but any other leftover would fail the foreign keys.
 */
export const epicsTable: Migration = {
  id: 9,
  name: "epics-table",
  sql: `CREATE TABLE epics (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  device_id TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX epics_project ON epics (project_id);
INSERT INTO epics (id, project_id, title, body, created_at, updated_at, deleted_at, device_id, extra)
  SELECT id, project_id, title, body, created_at, updated_at, deleted_at, device_id, json_remove(extra, '$.epic')
  FROM tasks WHERE json_type(extra, '$.epic') = 'object';
DELETE FROM change_log WHERE entity_id IN (SELECT id FROM epics)
  OR entity_id IN (SELECT id FROM events WHERE task_id IN (SELECT id FROM epics))
  OR entity_id IN (SELECT id FROM artifacts WHERE task_id IN (SELECT id FROM epics))
  OR entity_id IN (SELECT id FROM runs WHERE task_id IN (SELECT id FROM epics));
INSERT INTO change_log (entity, entity_id, changed_at) SELECT 'epic', id, updated_at FROM epics;
DELETE FROM artifact_device_local WHERE artifact_id IN
  (SELECT id FROM artifacts WHERE task_id IN (SELECT id FROM epics));
DELETE FROM artifacts WHERE task_id IN (SELECT id FROM epics);
DELETE FROM events WHERE task_id IN (SELECT id FROM epics);
DELETE FROM runs WHERE task_id IN (SELECT id FROM epics);
DELETE FROM tasks WHERE id IN (SELECT id FROM epics);
UPDATE meta SET value = MAX(CAST(value AS INTEGER), 9) WHERE key = 'min_migration';`,
};
