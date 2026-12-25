import { createHash } from "node:crypto";

import { transaction, type Database } from "./connection.js";

export interface Migration {
  id: number;
  name: string;
  sql: string;
}

/**
 * The oldest migration a program must know to write safely. A migration that older
 * versions can't work alongside sets this to its own ID; the app and CLI both check it.
 */
export const minMigrationKey = "min_migration";

/**
 * Applies pending migrations in order, each in its own transaction.
 * Returns the ids it applied. Migrations are append-only: never edit or reorder one
 * that has shipped, add a new one instead.
 */
export function migrate(db: Database, migrations: readonly Migration[], now = Date.now): number[] {
  checkSequence(migrations);
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  ) STRICT`);

  const applied = new Map(
    db
      .prepare("SELECT id, name, checksum FROM schema_migrations ORDER BY id")
      .all()
      .map((row) => [Number(row["id"]), row] as const),
  );
  let expectedId = 1;
  for (const [id, row] of applied) {
    if (id !== expectedId++) {
      throw new Error("The database migration history has gaps. Restore a valid backup.");
    }
    const known = migrations[id - 1];
    // Added by a newer app or CLI. Migrations only add, so this version can carry on.
    if (!known) continue;
    if (known.name !== row["name"] || checksum(known) !== row["checksum"]) {
      throw new Error(
        `Migration ${id} (${known.name}) has changed. Shipped migrations must not change.`,
      );
    }
  }

  if (applied.size > migrations.length) {
    const needed = db.prepare("SELECT value FROM meta WHERE key = ?").get(minMigrationKey)?.[
      "value"
    ];
    if (Number(needed ?? 0) > migrations.length)
      throw new Error("A newer version of Bottleneck upgraded your data. Update the app.");
  }

  const ran: number[] = [];
  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    try {
      transaction(db, () => {
        db.exec(migration.sql);
        db.prepare(
          "INSERT INTO schema_migrations (id, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
        ).run(migration.id, migration.name, checksum(migration), now());
      });
    } catch (error) {
      throw new Error(`Migration ${migration.id} (${migration.name}) failed`, { cause: error });
    }
    ran.push(migration.id);
  }
  return ran;
}

function checksum(migration: Migration): string {
  return createHash("sha256").update(migration.sql).digest("hex");
}

function checkSequence(migrations: readonly Migration[]): void {
  migrations.forEach((migration, index) => {
    if (migration.id !== index + 1) {
      throw new Error(
        `Migrations must be numbered 1, 2, 3… without gaps. Found ${migration.id} at position ${index + 1}.`,
      );
    }
  });
}
