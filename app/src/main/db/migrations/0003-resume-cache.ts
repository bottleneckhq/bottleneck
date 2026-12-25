import type { Migration } from "../migrate.js";

export const resumeCache: Migration = {
  id: 3,
  name: "resume-cache",
  sql: `CREATE TABLE resume_cache_device_local (
 task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 device_id TEXT NOT NULL,
 provider TEXT NOT NULL,
 session_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 model TEXT,
 observed_at INTEGER NOT NULL,
 context_tokens INTEGER,
 read_tokens INTEGER,
 write_tokens INTEGER,
 lifetime_ms INTEGER,
 PRIMARY KEY (task_id, device_id, provider, session_id)
 ) STRICT;`,
};
