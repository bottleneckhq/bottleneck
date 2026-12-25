import { uuidv7 } from "#schema";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { getOrCreateDeviceId } from "./meta.js";
import { createProjectsRepository } from "./projects.js";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function setup() {
  const db = openDatabase(":memory:");
  databases.push(db);
  migrate(db, migrations);
  return { db, deviceId: getOrCreateDeviceId(db), projects: createProjectsRepository(db) };
}

test("the device id is created once and then reused", () => {
  const { db, deviceId } = setup();
  expect(getOrCreateDeviceId(db)).toBe(deviceId);
});

test("projects round-trip, keep unknown fields, and log the change", () => {
  const { db, deviceId, projects } = setup();
  const now = 1_700_000_000_000;
  const project = {
    id: uuidv7(now),
    name: "bottleneck",
    defaultBranch: "main",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    deviceId,
    fromNewerVersion: { keep: true },
  };

  projects.insert(project);

  expect(projects.get(project.id)).toEqual(project);
  expect(projects.list().map((p) => p.name)).toEqual(["bottleneck"]);
  expect(db.prepare("SELECT entity, entity_id FROM change_log").all()).toEqual([
    { entity: "project", entity_id: project.id },
  ]);
});

test("a missing project is null", () => {
  expect(setup().projects.get(uuidv7())).toBeNull();
});

test("project and outbox changes roll back together if the outbox write fails", () => {
  const { db, deviceId, projects } = setup();
  db.exec(
    "CREATE TRIGGER reject_change BEFORE INSERT ON change_log BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END",
  );
  const id = uuidv7();
  expect(() =>
    projects.insert({
      id,
      deviceId,
      name: "bottleneck",
      defaultBranch: null,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    }),
  ).toThrow(/outbox unavailable/);
  expect(projects.get(id)).toBeNull();
  expect(db.prepare("SELECT count(*) AS count FROM change_log").get()?.["count"]).toBe(0);
});

test("device identity and projects survive closing and reopening the database", () => {
  const directory = mkdtempSync(join(tmpdir(), "bottleneck-db-"));
  let db: Database | undefined;
  try {
    const path = join(directory, "bottleneck.db");
    db = openDatabase(path);
    migrate(db, migrations);
    const deviceId = getOrCreateDeviceId(db);
    const project = {
      id: uuidv7(),
      deviceId,
      name: "bottleneck",
      defaultBranch: "main",
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };
    createProjectsRepository(db).insert(project);
    db.close();
    db = undefined;
    db = openDatabase(path);
    expect(migrate(db, migrations)).toEqual([]);
    expect(getOrCreateDeviceId(db)).toBe(deviceId);
    expect(createProjectsRepository(db).get(project.id)).toEqual(project);
  } finally {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
