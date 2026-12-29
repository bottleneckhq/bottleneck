import type { Migration } from "../migrate.js";

// Older builds set a started task's agent back to its first one when they queue or edit it.
export const agentSwitch: Migration = {
  id: 10,
  name: "agent-switch",
  sql: `UPDATE meta SET value = MAX(CAST(value AS INTEGER), 10) WHERE key = 'min_migration';`,
};
