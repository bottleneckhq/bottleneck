import { createClient } from "#api";
import { uuidv7, type Task } from "#schema";
import { afterEach, expect, test } from "vitest";

import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createHandlers } from "../handlers.js";
import { handleInvoke } from "../ipc/router.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createTasksRepository } from "../repositories/tasks.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsService } from "./projects.js";
import { createSettingsService } from "./settings.js";
import { createTasksService } from "./tasks.js";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function setup(now = () => 100) {
  const db = openDatabase(":memory:");
  databases.push(db);
  migrate(db, migrations);
  const deviceId = getOrCreateDeviceId(db);
  const projects = createProjectsRepository(db);
  const project = projects.insert({
    id: uuidv7(),
    name: "bottleneck",
    defaultBranch: "main",
    deviceId,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  });
  const tasks = createTasksService(db, deviceId, now);
  const handlers = createHandlers({
    appVersion: "0.0.0",
    projects: createProjectsService(db, deviceId),
    tasks,
    settings: createSettingsService(db, deviceId),
    events: createEventsRepository(db),
  });
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (request) => {
      const result = await handleInvoke(handlers, request, true);
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
      return result.data;
    },
  });
  const draft = () =>
    tasks.create({ projectId: project.id, title: "Build the board", body: "A prompt" });
  return { db, deviceId, project, tasks, client, draft };
}

test("creates and reads drafts through the real validated client, router, and SQLite", async () => {
  const { client, project, db } = setup();
  const { task } = await client.call("tasks.create", {
    projectId: project.id,
    title: "  Build the board  ",
    body: "A prompt",
    provider: "codex",
  });
  expect(task).toMatchObject({
    title: "Build the board",
    status: "draft",
    provider: "codex",
    model: null,
    needsInputReason: null,
  });
  expect((await client.call("tasks.get", { id: task.id })).task).toEqual(task);
  expect((await client.call("tasks.list", {})).tasks).toEqual([task]);
  expect(db.prepare("SELECT kind FROM events WHERE task_id = ?").all(task.id)).toEqual([
    { kind: "task.created" },
  ]);
  expect(db.prepare("SELECT entity FROM change_log ORDER BY seq").all()).toEqual([
    { entity: "project" },
    { entity: "task" },
    { entity: "event" },
  ]);
});

test("creates and updates tasks with more than 20 tags through the validated API", async () => {
  const { client, project } = setup();
  const tags = Array.from({ length: 25 }, (_, index) => `Ticket ${index + 1}`);
  const { task } = await client.call("tasks.create", {
    projectId: project.id,
    title: "Tagged task",
    body: "",
    tags,
  });
  expect(task.tags).toEqual(tags);

  const updatedTags = [...tags, "Another ticket"];
  await client.call("tasks.update", { id: task.id, tags: updatedTags });
  expect((await client.call("tasks.get", { id: task.id })).task.tags).toEqual(updatedTags);
});

test("filters tasks by project/status and hides tombstones", () => {
  const { tasks, draft, project } = setup();
  const first = draft();
  const second = draft();
  tasks.update({ id: first.id, status: "queued" });
  expect(tasks.list({ projectId: project.id, status: "queued" }).map((t) => t.id)).toEqual([
    first.id,
  ]);
  expect(tasks.list({ projectId: uuidv7() })).toEqual([]);
  const archived = tasks.archive(second.id);
  expect(archived.deletedAt).toBe(101);
  expect(tasks.list().map((t) => t.id)).toEqual([first.id]);
  expect(() => tasks.get(second.id)).toThrow(/not found/);
});

test("archiving preserves the task's intent, note and layout and logs the change", async () => {
  const { client, db, deviceId, draft } = setup();
  const settings = createSettingsService(db, deviceId);
  const task = draft();
  const keys = [`ui.taskWorkspace.${task.id}`, `mod.bottleneck.notes:task.${task.id}`];
  const app = { scope: "app", projectId: null } as const;
  const saved = keys.map((key) => settings.update({ ...app, key, value: "Saved" }));

  await expect(client.call("tasks.delete", { id: task.id })).resolves.toEqual({
    task: { ...task, deletedAt: 101, updatedAt: 101 },
  });
  expect(keys.map((key) => settings.get({ ...app, key }))).toEqual(saved);
  expect(
    db
      .prepare(
        `SELECT e.kind, c.changed_at FROM events e JOIN change_log c
      ON c.entity = 'event' AND c.entity_id = e.id WHERE e.task_id = ? ORDER BY e.created_at`,
      )
      .all(task.id),
  ).toEqual([
    { kind: "task.created", changed_at: 100 },
    { kind: "task.archived", changed_at: 101 },
  ]);
});

test("status changes fire once, preserve intent, and clear input reasons on exit", () => {
  const { tasks, draft, db } = setup();
  const manual = draft();
  expect(tasks.update({ id: manual.id, status: "needs_input" })).toMatchObject({
    status: "needs_input",
    needsInputReason: null,
  });
  const task = draft();
  const waiting = tasks.update({
    id: task.id,
    status: "needs_input",
    needsInputReason: "question",
  });
  expect(waiting.updatedAt).toBe(101);
  expect(tasks.update({ id: task.id, status: "needs_input" })).toEqual(waiting);
  expect(tasks.update({ id: task.id, status: "queued" })).toMatchObject({
    needsInputReason: null,
    updatedAt: 102,
    body: task.body,
  });
  expect(
    db.prepare("SELECT count(*) AS count FROM events WHERE kind = 'task.status_changed'").get()?.[
      "count"
    ],
  ).toBe(3);
});

test("only the conversation brings updatedAt to the current time", () => {
  let clock = 100;
  const { db, tasks, draft } = setup(() => clock);
  const { id } = draft();
  const edits: Partial<Task>[] = [
    { title: "Renamed" },
    { tags: ["ABC-1"] },
    { status: "needs_input" },
    { status: "pending_approval" },
    { status: "done" },
    { body: "Not a draft" },
    { status: "draft" },
    { provider: "codex" },
  ];
  for (const [index, edit] of edits.entries()) {
    clock = 1_000 * (index + 1);
    expect(tasks.update({ id, ...edit }).updatedAt).toBe(101 + index);
    // The timeline and outbox keep the time of the edit itself.
    const event = createEventsRepository(db).list({ taskId: id, order: "desc", limit: 1 })[0];
    expect(event).toMatchObject({ createdAt: clock });
    expect(
      db.prepare("SELECT MAX(changed_at) AS at FROM change_log WHERE entity = 'task'").get()?.[
        "at"
      ],
    ).toBe(clock);
  }

  clock = 10_000;
  const asked = { id, status: "needs_input", needsInputReason: "question" } as const;
  expect(tasks.update(asked).updatedAt).toBe(10_000);
  clock = 11_000;
  expect(tasks.update({ ...asked, needsInputReason: "permission" }).updatedAt).toBe(11_000);
  clock = 12_000;
  expect(tasks.update({ id, title: "Done now", status: "done" }).updatedAt).toBe(11_001);
  expect(tasks.archive(id)).toMatchObject({ deletedAt: 12_000, updatedAt: 11_002 });
});

test("editing a draft's prompt and running it bring updatedAt to the current time", () => {
  let clock = 100;
  const { tasks, draft, project } = setup(() => clock);
  const { id } = draft();
  const steps: Partial<Task>[] = [
    { body: "Another prompt" },
    { status: "queued" },
    { status: "working" },
    { status: "pending_approval" },
  ];
  for (const step of steps) {
    clock += 1_000;
    expect(tasks.update({ id, ...step }).updatedAt).toBe(clock);
  }
  // The title is the prompt when there is no other.
  const short = tasks.create({ projectId: project.id, title: "Fix it", body: "" });
  clock += 1_000;
  expect(tasks.update({ id: short.id, title: "Fix it now" }).updatedAt).toBe(clock);
});

test("rolls back task, event, and outbox together on a failed log write", () => {
  const { db, tasks, draft } = setup();
  const task = draft();
  const before = db.prepare("SELECT count(*) AS count FROM events").get()?.["count"];
  db.exec(
    "CREATE TRIGGER reject_event_change BEFORE INSERT ON change_log WHEN NEW.entity = 'event' BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END",
  );
  expect(() => tasks.update({ id: task.id, status: "queued" })).toThrow(/outbox unavailable/);
  expect(tasks.get(task.id)).toEqual(task);
  expect(db.prepare("SELECT count(*) AS count FROM events").get()?.["count"]).toBe(before);
  expect(db.prepare("SELECT count(*) AS count FROM change_log").get()?.["count"]).toBe(3);
});

test("keeps future fields and origin identity when editing", () => {
  const { tasks, draft, db } = setup();
  const task = draft();
  createTasksRepository(db).save({ ...task, futureField: { keep: true } });
  const changed = tasks.update({
    id: task.id,
    title: "New title",
    provider: "codex",
    model: "test-model",
  });
  expect(changed["futureField"]).toEqual({ keep: true });
  expect(changed).toMatchObject({
    id: task.id,
    deviceId: task.deviceId,
    createdAt: task.createdAt,
    body: task.body,
  });
  expect(tasks.update({ id: task.id, model: null }).model).toBeNull();
});

test("rejects blank titles and missing projects without writing anything", () => {
  const { tasks, project } = setup();
  expect(() => tasks.create({ projectId: project.id, title: "   ", body: "" })).toThrow();
  expect(() => tasks.create({ projectId: uuidv7(), title: "Task", body: "" })).toThrow(
    /Project not found/,
  );
  expect(tasks.list()).toEqual([]);
});

test("queue assignment honors task overrides and provider-specific project defaults", () => {
  const { db, deviceId, tasks, project, draft } = setup();
  const settings = createSettingsService(db, deviceId);
  settings.update({
    scope: "app",
    projectId: null,
    key: "agent.defaults",
    value: { provider: "codex", model: "app-model", effortLevel: "low" },
  });
  settings.update({
    scope: "project",
    projectId: project.id,
    key: "agent.defaults",
    value: { provider: "claude", model: "project-model", effortLevel: "high" },
  });
  const inherited = draft();
  expect(tasks.update({ id: inherited.id, status: "queued" })).toMatchObject({
    provider: "claude",
    model: "project-model",
    effortLevel: "high",
  });
  const explicit = draft();
  expect(
    tasks.update({ id: explicit.id, status: "queued", provider: "codex", model: "task-model" }),
  ).toMatchObject({ provider: "codex", model: "task-model", effortLevel: "low" });
  const custom = draft();
  expect(tasks.update({ id: custom.id, status: "queued", provider: "custom" })).toMatchObject({
    provider: "custom",
    model: null,
    effortLevel: null,
  });
  settings.update({
    scope: "project",
    projectId: project.id,
    key: "agent.defaults",
    value: { provider: "claude", model: "changed-model" },
  });
  expect(tasks.get(inherited.id).model).toBe("project-model");
});

test("moves an unstarted task through the validated API and persists its project and timeline", async () => {
  const { db, tasks, draft, project, client } = setup();
  const target = createProjectsRepository(db).insert({ ...project, id: uuidv7(), name: "Target" });
  const task = draft();
  const { task: moved } = await client.call("tasks.update", { id: task.id, projectId: target.id });
  expect(moved).toMatchObject({
    projectId: target.id,
    title: task.title,
    body: task.body,
    deviceId: task.deviceId,
    createdAt: task.createdAt,
  });
  expect((await client.call("tasks.get", { id: task.id })).task).toEqual(moved);
  expect(tasks.list({ projectId: project.id })).toEqual([]);
  expect(tasks.list({ projectId: target.id })).toEqual([moved]);
  const event = createEventsRepository(db).list({ taskId: task.id }).at(-1)!;
  expect(event).toMatchObject({ kind: "task.updated", data: { fields: ["projectId"] } });
  expect(
    db
      .prepare("SELECT count(*) AS count FROM change_log WHERE entity_id IN (?, ?)")
      .get(task.id, event.id)?.["count"],
  ).toBe(3);
  expect(tasks.update({ id: task.id, projectId: target.id })).toEqual(moved);
});

test("rejects missing or deleted destination projects without changing the task or outbox", () => {
  const { db, tasks, draft, project } = setup();
  const deleted = createProjectsRepository(db).insert({ ...project, id: uuidv7(), deletedAt: 2 });
  const task = draft();
  const before = db.prepare("SELECT count(*) AS count FROM change_log").get();
  for (const projectId of [uuidv7(), deleted.id]) {
    expect(() => tasks.update({ id: task.id, projectId })).toThrow(/Project not found/);
    expect(tasks.get(task.id)).toEqual(task);
  }
  expect(db.prepare("SELECT count(*) AS count FROM change_log").get()).toEqual(before);
});

test("rolls back a project move if its timeline/outbox write fails", () => {
  const { db, tasks, draft, project } = setup();
  const target = createProjectsRepository(db).insert({ ...project, id: uuidv7(), name: "Target" });
  const task = draft();
  db.exec(
    "CREATE TRIGGER reject_move_log BEFORE INSERT ON change_log WHEN NEW.entity = 'event' BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END",
  );
  expect(() => tasks.update({ id: task.id, projectId: target.id })).toThrow(/outbox unavailable/);
  expect(tasks.get(task.id)).toEqual(task);
  expect(createEventsRepository(db).list({ taskId: task.id })).toHaveLength(1);
});

test("queue assignment uses the new project's defaults after moving an unstarted task", () => {
  const { db, deviceId, tasks, draft, project } = setup();
  const target = createProjectsRepository(db).insert({ ...project, id: uuidv7(), name: "Target" });
  createSettingsService(db, deviceId).update({
    scope: "project",
    projectId: target.id,
    key: "agent.defaults",
    value: { provider: "claude", model: "target-model", effortLevel: "high" },
  });
  const task = draft();
  expect(tasks.update({ id: task.id, projectId: target.id, status: "queued" })).toMatchObject({
    projectId: target.id,
    provider: "claude",
    model: "target-model",
    effortLevel: "high",
  });
  expect(tasks.get(task.id).projectId).toBe(target.id);
});

test("saves what a task depends on, and refuses loops and other projects' tasks", async () => {
  const { client, db, project } = setup();
  const create = async (title: string, projectId = project.id) =>
    (await client.call("tasks.create", { projectId, title, body: "" })).task;
  const other = createProjectsRepository(db).insert({ ...project, id: uuidv7(), name: "other" });
  const [a, b, c] = [await create("A"), await create("B"), await create("C")];
  const elsewhere = await create("Elsewhere", other.id);
  const needs = async (id: string, dependsOn: string[]) =>
    (await client.call("tasks.update", { id, dependsOn })).task;

  expect((await needs(b.id, [a.id, a.id])).dependsOn).toEqual([a.id]);
  await needs(c.id, [b.id]);
  await expect(needs(a.id, [c.id])).rejects.toThrow("already depends on this task");
  await expect(needs(a.id, [a.id])).rejects.toThrow("can't depend on itself");
  await expect(needs(a.id, [elsewhere.id])).rejects.toThrow("tasks in its project");

  // An archived prerequisite doesn't get in the way of other changes to the list.
  await client.call("tasks.delete", { id: b.id });
  expect((await needs(c.id, [b.id, a.id])).dependsOn).toEqual([b.id, a.id]);
  const { task: moved } = await client.call("tasks.update", { id: c.id, projectId: other.id });
  expect(moved).not.toHaveProperty("dependsOn");
});
