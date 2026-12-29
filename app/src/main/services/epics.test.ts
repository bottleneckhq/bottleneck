import { createClient } from "#api";
import { GENERAL_PROJECT_ID, uuidv7 } from "#schema";
import { afterEach, expect, test } from "vitest";

import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createHandlers } from "../handlers.js";
import { handleInvoke } from "../ipc/router.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createEventsRepository } from "../repositories/events.js";
import { createEpicsService } from "./epics.js";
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
    epics: createEpicsService(db, deviceId, tasks, now),
  });
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (request) => {
      const result = await handleInvoke(handlers, request, true);
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
      return result.data;
    },
  });
  return { db, project, projects, tasks, client };
}

test("groups new and existing tasks into an epic and releases them", async () => {
  const { client, project } = setup();
  const { epic } = await client.call("epics.create", {
    projectId: project.id,
    title: "Epics",
    body: "",
  });
  const { task: added } = await client.call("epics.addTask", {
    id: epic.id,
    title: "New",
    body: "",
  });
  const { task: existing } = await client.call("tasks.create", {
    projectId: project.id,
    title: "Existing",
    body: "",
  });
  await client.call("epics.setTask", { taskId: existing.id, epicId: epic.id });
  const members = async () =>
    (await client.call("tasks.list", {})).tasks
      .filter((task) => task.epicId === epic.id)
      .map((task) => task.id)
      .sort();
  expect(await members()).toEqual([added.id, existing.id].sort());

  await client.call("epics.setTask", { taskId: added.id, epicId: null });
  expect(await members()).toEqual([existing.id]);

  const updated = await client.call("epics.update", { id: epic.id, title: "Plan", body: "Notes" });
  expect(updated.epic).toMatchObject({ id: epic.id, title: "Plan", body: "Notes" });
  expect(await client.call("epics.list", { projectId: project.id })).toEqual({
    epics: [updated.epic],
  });
  expect(await client.call("epics.list", { projectId: uuidv7() })).toEqual({ epics: [] });
  expect((await client.call("tasks.list", {})).tasks.map((task) => task.id)).not.toContain(epic.id);
});

test("moving a task into an epic keeps its place on the board", async () => {
  let clock = 100;
  const { client, project } = setup(() => clock);
  const input = { projectId: project.id, title: "Title", body: "" };
  const { epic } = await client.call("epics.create", input);
  const { task } = await client.call("tasks.create", input);
  clock = 5_000;
  const renamed = await client.call("epics.update", { id: epic.id, title: "Plan", body: "Notes" });
  expect(renamed.epic.updatedAt).toBe(5_000);
  const added = await client.call("epics.setTask", { taskId: task.id, epicId: epic.id });
  expect(added.task.updatedAt).toBe(101);
});

test("refuses memberships and edits that would break an epic", async () => {
  const { client, project, projects } = setup();
  const other = projects.insert({ ...project, id: uuidv7(), name: "other" });
  const create = (projectId: string) =>
    client.call("epics.create", { projectId, title: "Epic", body: "" });
  const { epic } = await create(project.id);
  const { epic: foreign } = await create(other.id);
  const { task } = await client.call("epics.addTask", { id: epic.id, title: "Task", body: "" });

  await expect(
    client.call("epics.setTask", { taskId: task.id, epicId: foreign.id }),
  ).rejects.toThrow("invalid_input");
  // An epic is not a task, and a task is not an epic.
  await expect(client.call("epics.setTask", { taskId: epic.id, epicId: epic.id })).rejects.toThrow(
    "not_found",
  );
  await expect(client.call("epics.setTask", { taskId: task.id, epicId: task.id })).rejects.toThrow(
    "not_found",
  );
  await expect(
    client.call("epics.update", { id: task.id, title: "Task", body: "" }),
  ).rejects.toThrow("not_found");
  await expect(create(GENERAL_PROJECT_ID)).rejects.toThrow("invalid_input");
  await expect(client.call("tasks.update", { id: task.id, projectId: other.id })).rejects.toThrow(
    "invalid_input",
  );
});
