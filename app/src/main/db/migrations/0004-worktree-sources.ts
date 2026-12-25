import type { Migration } from "../migrate.js";

/** The original folder of an extra directory's worktree; null for the project folder's. */
export const worktreeSources: Migration = {
  id: 4,
  name: "worktree-sources",
  sql: `ALTER TABLE artifact_device_local ADD COLUMN source_path TEXT;`,
};
