import type { Migration } from "../migrate.js";

export const epics: Migration = {
  id: 5,
  name: "epics",
  sql: `CREATE INDEX tasks_epic_id ON tasks(json_extract(extra, '$.epicId'))
    WHERE deleted_at IS NULL;
CREATE TABLE epic_device_local (
  epic_id TEXT NOT NULL REFERENCES tasks(id),
  device_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (json_valid(state)),
  PRIMARY KEY (epic_id, device_id)
) STRICT;
INSERT INTO meta (key, value) VALUES ('min_migration', '5')
  ON CONFLICT(key) DO UPDATE SET value = MAX(CAST(value AS INTEGER), 5);`,
};
