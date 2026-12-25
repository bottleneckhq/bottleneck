import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { openDatabase } from "./connection.js";
import { copyDataFolder } from "./data-folder.js";
import { migrate } from "./migrate.js";
import { migrations } from "./migrations/index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folders() {
  const root = mkdtempSync(join(tmpdir(), "bottleneck-data-"));
  roots.push(root);
  const from = join(root, "old");
  mkdirSync(join(from, "attachments"), { recursive: true });
  return { from, to: join(root, "shared", "data") };
}

function seed(folder: string, value: string) {
  mkdirSync(folder, { recursive: true });
  const db = openDatabase(join(folder, "bottleneck.db"));
  migrate(db, migrations);
  db.prepare("INSERT INTO meta (key, value) VALUES ('device_id', ?)").run(value);
  return db;
}

function deviceId(folder: string) {
  const db = openDatabase(join(folder, "bottleneck.db"));
  try {
    return db.prepare("SELECT value FROM meta WHERE key = 'device_id'").get()?.["value"];
  } finally {
    db.close();
  }
}

test("copies the database and images, and keeps the originals", () => {
  const { from, to } = folders();
  // Left open, so the change is still only in the write-ahead log.
  const db = seed(from, "original");
  writeFileSync(join(from, "attachments", "a.png"), "image");
  expect(copyDataFolder(from, to)).toBe(true);
  db.close();
  expect(deviceId(to)).toBe("original");
  expect(readFileSync(join(to, "attachments", "a.png"), "utf8")).toBe("image");
  expect(deviceId(from)).toBe("original");
  expect(existsSync(join(from, "attachments", "a.png"))).toBe(true);
});

test("never replaces a database that is already there", () => {
  const { from, to } = folders();
  seed(from, "old").close();
  seed(to, "current").close();
  expect(copyDataFolder(from, to)).toBe(false);
  expect(deviceId(to)).toBe("current");
});

test("starts empty when there is nothing to copy", () => {
  const { from, to } = folders();
  expect(copyDataFolder(from, to)).toBe(false);
  expect(existsSync(join(to, "bottleneck.db"))).toBe(false);
});

test("leaves nothing half-copied when the original can't be read", () => {
  const { from, to } = folders();
  writeFileSync(join(from, "bottleneck.db"), "not a database");
  expect(() => copyDataFolder(from, to)).toThrow(/original is unchanged/);
  expect(existsSync(join(to, "bottleneck.db"))).toBe(false);
});
