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
    expect(migrate(db, migrations)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(tables(db)).toEqual([
      "artifact_device_local",
      "artifacts",
      "change_log",
      "cli_executable_device_local",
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
    const future = { id: 9, name: "future", sql: "CREATE TABLE future (id TEXT) STRICT;" };
    migrate(db, [...migrations, future]);
    expect(migrate(db, migrations)).toEqual([]);
  });

  test("requires an archive-aware client after the archive migration", () => {
    const db = openDatabase(":memory:");
    migrate(db, migrations);
    expect(() => migrate(db, migrations.slice(0, 6))).toThrow(/Update the app/);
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
    migrate(db, [...migrations, { id: 9, name: "future", sql: "SELECT 1;" }]);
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
