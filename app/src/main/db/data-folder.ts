import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const databaseFile = "bottleneck.db";
const tables = ["projects", "tasks", "runs", "events", "artifacts", "settings", "meta"];

const counts = (db: DatabaseSync) =>
  tables.map((table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.["n"]));

/**
 * Copies data from the app's own folder, where earlier builds kept it, to the folder it
 * shares with the CLI. Uninstallers can delete the app's folder. The originals stay, and
 * an existing database is never replaced. Returns whether it copied anything.
 */
export function copyDataFolder(from: string, to: string): boolean {
  const source = join(from, databaseFile);
  const target = join(to, databaseFile);
  mkdirSync(to, { recursive: true, mode: 0o700 });
  if (existsSync(target) || !existsSync(source)) return false;
  const temporary = join(to, `${databaseFile}.${process.pid}.tmp`);
  rmSync(temporary, { force: true });
  try {
    const original = new DatabaseSync(source);
    try {
      // Includes changes still in the write-ahead log, unlike copying the file.
      original.prepare("VACUUM INTO ?").run(temporary);
      const copy = new DatabaseSync(temporary);
      try {
        if (
          copy.prepare("PRAGMA integrity_check").get()?.["integrity_check"] !== "ok" ||
          String(counts(copy)) !== String(counts(original))
        )
          throw new Error("The copy doesn't match the original.");
      } finally {
        copy.close();
      }
    } finally {
      original.close();
    }
    const attachments = join(from, "attachments");
    if (existsSync(attachments))
      cpSync(attachments, join(to, "attachments"), { recursive: true, preserveTimestamps: true });
    // Last, so an interrupted copy starts over on the next launch.
    renameSync(temporary, target);
    return true;
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new Error(`Could not copy your data to ${to}. The original is unchanged.`, {
      cause: error,
    });
  }
}
