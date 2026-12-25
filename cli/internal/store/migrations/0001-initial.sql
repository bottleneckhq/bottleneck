
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  default_branch TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  device_id TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'queued', 'working', 'needs_input', 'pending_approval', 'done')),
  needs_input_reason TEXT CHECK (needs_input_reason IN ('question', 'permission', 'auth', 'budget')),
  provider TEXT,
  model TEXT,
  effort_level TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  device_id TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX tasks_project_status ON tasks (project_id, status);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  effort TEXT NOT NULL,
  session_id TEXT,
  cost_usd REAL,
  tokens TEXT,
  started_at INTEGER,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'needs_input', 'exited')),
  exit_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  device_id TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX runs_task ON runs (task_id);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  run_id TEXT REFERENCES runs (id),
  kind TEXT NOT NULL,
  message TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  device_id TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX events_task ON events (task_id, id);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  run_id TEXT REFERENCES runs (id),
  kind TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  device_id TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX artifacts_task ON artifacts (task_id);

CREATE TABLE settings (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('app', 'project')),
  project_id TEXT REFERENCES projects (id),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  device_id TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE UNIQUE INDEX settings_key ON settings (scope, COALESCE(project_id, ''), key);

-- Device-local rows never sync. Absolute paths live only here.
CREATE TABLE project_device_local (
  project_id TEXT NOT NULL REFERENCES projects (id),
  device_id TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  extra_directory_paths TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, device_id)
) STRICT;

CREATE TABLE artifact_device_local (
  artifact_id TEXT NOT NULL REFERENCES artifacts (id),
  device_id TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, device_id)
) STRICT;

CREATE TABLE cli_executable_device_local (
  device_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  executable_path TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, provider)
) STRICT;

-- Outbox for future sync: one row per change to a syncable record.
CREATE TABLE change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  changed_at INTEGER NOT NULL
) STRICT;
