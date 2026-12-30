import { resolve } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { openDatabase as connect, type Database } from "./connection.js";
import { migrate, type Migration } from "./migrate.js";
import { migrations } from "./migrations/index.js";

const tables = (db: ReturnType<typeof openDatabase>) =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row["name"]);

const databases: Database[] = [];
function openDatabase(path: string): Database {
  const db = connect(path);
  databases.push(db);
  return db;
}
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("migrate", () => {
  test("creates every table on a fresh database", () => {
    const db = openDatabase(":memory:");
    expect(migrate(db, migrations)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(tables(db)).toEqual([
      "artifact_device_local",
      "artifacts",
      "change_log",
      "cli_executable_device_local",
      "epics",
      "events",
      "meta",
      "project_device_local",
      "projects",
      "resume_cache_device_local",
      "runs",
      "schema_migrations",
      "settings",
      "tasks",
      "usage_device_local",
    ]);
  });

  test("does nothing the second time", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations);
    expect(migrate(db, migrations)).toEqual([]);
  });

  test("rolls back a failing migration completely", () => {
    const db = openDatabase(":memory:");
    const broken: Migration[] = [
      { id: 1, name: "ok", sql: "CREATE TABLE a (id TEXT) STRICT;" },
      { id: 2, name: "broken", sql: "CREATE TABLE b (id TEXT) STRICT; SELECT * FROM missing;" },
    ];
    expect(() => migrate(db, broken)).toThrow(/Migration 2 \(broken\) failed/);
    expect(tables(db)).toEqual(["a", "schema_migrations"]);
    expect(
      db
        .prepare("SELECT id FROM schema_migrations")
        .all()
        .map((r) => r["id"]),
    ).toEqual([1]);
  });

  test("rejects gaps in the numbering", () => {
    const db = openDatabase(":memory:");
    expect(() => migrate(db, [{ id: 2, name: "two", sql: "" }])).toThrow(/without gaps/);
  });

  test("keeps working after a newer version adds to the database", () => {
    const db = openDatabase(":memory:");
    const future = { id: 12, name: "future", sql: "CREATE TABLE future (id TEXT) STRICT;" };
    migrate(db, [...migrations, future]);
    expect(migrate(db, migrations)).toEqual([]);
  });

  test("requires an archive-aware client after the archive migration", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations);
    expect(() => migrate(db, migrations.slice(0, 6))).toThrow(/Update the app/);
  });

  test("requires a client that keeps a switched task's agent", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations);
    expect(() => migrate(db, migrations.slice(0, 9))).toThrow(/Update the app/);
  });

  test("requires a client that gives a forked task its conversation", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations);
    expect(() => migrate(db, migrations.slice(0, 10))).toThrow(/Update the app/);
  });

  test("moves epics out of the tasks table with their tasks still in them", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations.slice(0, 8));
    db.exec(`INSERT INTO projects (id, name, created_at, updated_at, device_id) VALUES ('p', 'App', 1, 1, 'd');
      INSERT INTO tasks (id, project_id, title, body, status, created_at, updated_at, device_id, extra) VALUES
        ('epic', 'p', 'Launch', 'Plan', 'draft', 2, 3, 'd', '{"epic":{},"later":"kept"}'),
        ('member', 'p', 'Work', '', 'draft', 4, 5, 'd', '{"epicId":"epic"}');
      INSERT INTO runs (id, task_id, provider, model, effort, status, created_at, updated_at, device_id)
        VALUES ('run', 'epic', 'codex', 'm', '{}', 'exited', 1, 1, 'd');
      INSERT INTO events (id, task_id, run_id, kind, created_at, updated_at, device_id) VALUES
        ('e1', 'epic', 'run', 'task.created', 1, 1, 'd'), ('e2', 'member', NULL, 'task.created', 1, 1, 'd');
      INSERT INTO artifacts (id, task_id, run_id, kind, created_at, updated_at, device_id)
        VALUES ('a', 'epic', 'run', 'worktree', 1, 1, 'd');
      INSERT INTO artifact_device_local (artifact_id, device_id, worktree_path, updated_at)
        VALUES ('a', 'd', '/tmp/a', 1);
      INSERT INTO change_log (entity, entity_id, changed_at) VALUES
        ('task', 'epic', 3), ('event', 'e1', 1), ('task', 'member', 5);`);

    expect(migrate(db, migrations)).toEqual([9, 10, 11]);
    expect(db.prepare("SELECT * FROM epics").all()).toEqual([
      {
        id: "epic",
        project_id: "p",
        title: "Launch",
        body: "Plan",
        created_at: 2,
        updated_at: 3,
        deleted_at: null,
        device_id: "d",
        extra: '{"later":"kept"}',
      },
    ]);
    expect(db.prepare("SELECT id, extra FROM tasks").all()).toEqual([
      { id: "member", extra: '{"epicId":"epic"}' },
    ]);
    expect(db.prepare("SELECT id FROM events").all()).toEqual([{ id: "e2" }]);
    expect(db.prepare("SELECT entity, entity_id FROM change_log ORDER BY seq").all()).toEqual([
      { entity: "task", entity_id: "member" },
      { entity: "epic", entity_id: "epic" },
    ]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(() => migrate(db, migrations.slice(0, 8))).toThrow(/Update the app/);
  });

  // The CLI embeds these files. After adding a migration, run
  // `BOTTLENECK_CLI_REPO=../cli pnpm test -u`.
  const cli = process.env["BOTTLENECK_CLI_REPO"];
  test.skipIf(!cli).each(migrations)(
    "gives the CLI the same SQL for migration $id",
    async ({ id, name, sql }) => {
      const file = `${String(id).padStart(4, "0")}-${name}.sql`;
      await expect(sql).toMatchFileSnapshot(resolve(cli!, "internal/store/migrations", file));
    },
  );

  test("detects a shipped migration that was renamed", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations);
    expect(() => migrate(db, [{ ...migrations[0]!, name: "renamed" }])).toThrow(/must not change/);
  });

  test("detects changes to applied SQL even when its name is unchanged", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations);
    expect(() => migrate(db, [{ ...migrations[0]!, sql: "SELECT 1;" }])).toThrow(/must not change/);
  });

  test("rejects a gap in applied history instead of rerunning migrations", () => {
    const db = openDatabase(":memory:");
    migrate(db, [...migrations, { id: 12, name: "future", sql: "SELECT 1;" }]);
    db.exec("DELETE FROM schema_migrations WHERE id = 1");
    expect(() => migrate(db, migrations)).toThrow(/history has gaps/);
  });

  test("enforces foreign keys for related records", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations);
    expect(() =>
      db
        .prepare(
          `INSERT INTO project_device_local
      (project_id, device_id, repo_path, updated_at) VALUES (?, ?, ?, ?)`,
        )
        .run("missing", "device", "/tmp/repo", 1),
    ).toThrow(/FOREIGN KEY/);
  });
});
