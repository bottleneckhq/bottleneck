import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient } from "#api";
import { uuidv7 } from "#schema";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";

import { openDatabase, type Database } from "./db/connection.js";
import { migrate } from "./db/migrate.js";
import { migrations } from "./db/migrations/index.js";
import { createHandlers } from "./handlers.js";
import { handleInvoke } from "./ipc/router.js";
import { createEventsRepository } from "./repositories/events.js";
import { getOrCreateDeviceId } from "./repositories/meta.js";
import { createProjectsService } from "./services/projects.js";
import { createSettingsService } from "./services/settings.js";
import { createTasksService } from "./services/tasks.js";
import { createTaskRepliesService } from "./services/task-replies.js";
import {
  defaultsValue,
  readDefaults,
  selectDefaultProvider,
} from "../renderer/src/board/preferences.js";

const root = mkdtempSync(join(tmpdir(), "bottleneck-board-api-"));
const repoPath = join(root, "repository with spaces");
const worktreePath = join(root, "worktree");
const extraPath = join(root, "extra");
const databases: Database[] = [];
beforeAll(() => {
  mkdirSync(extraPath);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(root, "no-global-config"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"]) delete env[key];
  const git = (...args: string[]) => execFileSync("git", args, { env, stdio: "pipe" });
  git("-c", "init.defaultBranch=main", "init", "--quiet", repoPath);
  git(
    "-C",
    repoPath,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "--quiet",
    "-m",
    "Initial",
  );
  git("-C", repoPath, "worktree", "add", "--quiet", "-b", "fixture-worktree", worktreePath);
});
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function setup(path = ":memory:") {
  const db = openDatabase(path);
  databases.push(db);
  migrate(db, migrations);
  const deviceId = getOrCreateDeviceId(db);
  const projects = createProjectsService(db, deviceId);
  const tasks = createTasksService(db, deviceId);
  const settings = createSettingsService(db, deviceId);
  const events = createEventsRepository(db);
  const handlers = createHandlers({
    appVersion: "0.0.0",
    projects,
    tasks,
    settings,
    events,
    replies: createTaskRepliesService(db, deviceId, tasks),
  });
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (request) => {
      const result = await handleInvoke(handlers, request, true);
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
      return result.data;
    },
  });
  return { db, deviceId, projects, tasks, settings, client };
}

test("creates projects through the public API and keeps paths out of syncable data", async () => {
  const { db, client, deviceId } = setup();
  const { project } = await client.call("projects.create", {
    name: " Bottleneck ",
    repoPath,
    extraDirectoryPaths: [extraPath],
  });
  expect(project).toMatchObject({ name: "Bottleneck", defaultBranch: null, deviceId });
  expect(project).not.toHaveProperty("repoPath");
  expect(project).not.toHaveProperty("extraDirectoryPaths");
  expect((await client.call("projects.list", {})).projects).toEqual([project]);
  expect(db.prepare("SELECT * FROM project_device_local").get()).toMatchObject({
    project_id: project.id,
    device_id: deviceId,
    repo_path: realpathSync(repoPath),
    extra_directory_paths: JSON.stringify([realpathSync(extraPath)]),
  });
  expect(db.prepare("SELECT extra FROM projects").get()?.["extra"]).toBe("{}");
  expect(db.prepare("SELECT entity, entity_id FROM change_log").all()).toEqual([
    { entity: "project", entity_id: project.id },
  ]);
});

test("board columns can't be saved as a plain setting, which would skip their checks", async () => {
  const { client, settings } = setup();
  for (const key of [
    "board.layout",
    "board.previousLayout",
    "board.assignments",
    `board.workflow.${uuidv7()}`,
  ]) {
    const identity = { scope: "app", projectId: null, key } as const;
    await expect(client.call("settings.update", { ...identity, value: {} })).rejects.toThrow(
      "invalid_input: Use board.save",
    );
    expect(settings.get(identity)).toBeNull();
  }
});

test("accepts a linked Git worktree and optional branch defaults", async () => {
  const { client } = setup();
  const { project } = await client.call("projects.create", {
    name: "Worktree",
    repoPath: worktreePath,
    defaultBranch: "main",
  });
  expect(project.defaultBranch).toBe("main");
});

test("accepts a folder that is not a Git repository", async () => {
  const { client, db } = setup();
  const { project } = await client.call("projects.create", { name: "Notes", repoPath: extraPath });
  expect(db.prepare("SELECT repo_path FROM project_device_local").get()).toEqual({
    repo_path: realpathSync(extraPath),
  });
  expect(project.defaultBranch).toBeNull();
});

test("rejects invalid project folder and extra-directory inputs without creating records", async () => {
  const { client, db } = setup();
  for (const input of [
    { name: "Missing repo", repoPath: join(root, "missing") },
    { name: "Relative repo", repoPath: "./relative" },
    { name: "   ", repoPath },
    { name: "Bad extra", repoPath, extraDirectoryPaths: [join(root, "missing")] },
  ])
    await expect(client.call("projects.create", input)).rejects.toThrow(/invalid_input/);
  expect(db.prepare("SELECT count(*) AS count FROM projects").get()?.["count"]).toBe(0);
  expect(db.prepare("SELECT count(*) AS count FROM change_log").get()?.["count"]).toBe(0);
});

test("a deleted folder doesn't block other project edits, but new paths must exist", async () => {
  const { client, projects } = setup();
  const folder = (name: string) => {
    mkdirSync(join(root, name));
    return realpathSync(join(root, name));
  };
  const [main, gone, added] = [folder("moved-main"), folder("deleted-extra"), folder("new-extra")];
  const {
    project: { id },
  } = await client.call("projects.create", {
    name: "Notes",
    repoPath: main,
    extraDirectoryPaths: [gone],
  });
  rmSync(gone, { recursive: true });
  rmSync(main, { recursive: true });

  const both = { repoPath: main, extraDirectoryPaths: [gone, added] };
  await client.call("projects.update", { id, name: "Renamed", ...both });
  expect(projects.get(id)?.name).toBe("Renamed");
  expect(projects.localPaths(id)).toEqual(both);

  const missing = join(root, "missing");
  for (const input of [{ repoPath: missing }, { extraDirectoryPaths: [gone, missing] }])
    await expect(client.call("projects.update", { id, ...input })).rejects.toThrow(/invalid_input/);
  expect(projects.localPaths(id)).toEqual(both);

  await client.call("projects.update", { id, extraDirectoryPaths: [added] });
  // Once removed, a folder that doesn't exist is new again.
  await expect(
    client.call("projects.update", { id, extraDirectoryPaths: [added, gone] }),
  ).rejects.toThrow(/invalid_input/);
});

test("project and outbox writes roll back when saving local paths fails", async () => {
  const { projects, db } = setup();
  db.exec(
    "CREATE TRIGGER reject_path BEFORE INSERT ON project_device_local BEGIN SELECT RAISE(ABORT, 'path write failed'); END",
  );
  await expect(projects.create({ name: "Bottleneck", repoPath })).rejects.toThrow(
    /path write failed/,
  );
  expect(db.prepare("SELECT count(*) AS count FROM projects").get()?.["count"]).toBe(0);
  expect(db.prepare("SELECT count(*) AS count FROM change_log").get()?.["count"]).toBe(0);
});

test("missing settings and explicit JSON-null values are distinguishable", async () => {
  const { client } = setup();
  const identity = { scope: "app" as const, projectId: null, key: "agent.defaults" };
  expect((await client.call("settings.get", identity)).setting).toBeNull();
  const { setting } = await client.call("settings.update", { ...identity, value: null });
  expect(setting.value).toBeNull();
  expect((await client.call("settings.get", identity)).setting).toEqual(setting);
});

test("settings edits preserve identity, future fields, and origin device", async () => {
  const { client, db } = setup();
  const identity = { scope: "app" as const, projectId: null, key: "agent.defaults" };
  const first = (
    await client.call("settings.update", { ...identity, value: { provider: "codex" } })
  ).setting;
  const origin = uuidv7();
  db.prepare("UPDATE settings SET device_id = ?, extra = ? WHERE id = ?").run(
    origin,
    JSON.stringify({ future: true }),
    first.id,
  );
  const changed = (
    await client.call("settings.update", {
      ...identity,
      value: { provider: "codex", model: "test-model" },
    })
  ).setting;
  expect(changed).toMatchObject({
    id: first.id,
    createdAt: first.createdAt,
    deviceId: origin,
    future: true,
  });
  expect(changed.updatedAt).toBeGreaterThan(first.updatedAt);
  expect(
    db.prepare("SELECT count(*) AS count FROM change_log WHERE entity = 'setting'").get()?.[
      "count"
    ],
  ).toBe(2);
  await client.call("settings.update", { ...identity, value: changed.value });
  expect(
    db.prepare("SELECT count(*) AS count FROM change_log WHERE entity = 'setting'").get()?.[
      "count"
    ],
  ).toBe(2);
});

test("settings are scoped to live projects and cannot use mismatched scope", async () => {
  const { client, db } = setup();
  const { project } = await client.call("projects.create", { name: "Bottleneck", repoPath });
  const identity = { scope: "project" as const, projectId: project.id, key: "agent.defaults" };
  await client.call("settings.update", { ...identity, value: { provider: "codex" } });
  expect((await client.call("settings.get", identity)).setting?.value).toEqual({
    provider: "codex",
  });
  expect(
    (await client.call("settings.get", { ...identity, scope: "app", projectId: null })).setting,
  ).toBeNull();
  await expect(client.call("settings.get", { ...identity, scope: "app" })).rejects.toThrow();
  await expect(
    client.call("settings.update", { ...identity, projectId: uuidv7(), value: null }),
  ).rejects.toThrow(/not_found/);
  db.prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").run(Date.now(), project.id);
  await expect(client.call("settings.get", identity)).rejects.toThrow(/not_found/);
});

test("restoring a tombstoned setting reuses its identity and rolls back on outbox failure", async () => {
  const { client, db } = setup();
  const identity = { scope: "app" as const, projectId: null, key: "agent.defaults" };
  const first = (await client.call("settings.update", { ...identity, value: 1 })).setting;
  db.prepare("UPDATE settings SET deleted_at = ? WHERE id = ?").run(Date.now(), first.id);
  expect((await client.call("settings.get", identity)).setting).toBeNull();
  const restored = (await client.call("settings.update", { ...identity, value: 2 })).setting;
  expect(restored.id).toBe(first.id);
  expect(restored.deletedAt).toBeNull();
  db.exec(
    "CREATE TRIGGER reject_setting BEFORE INSERT ON change_log WHEN NEW.entity = 'setting' BEGIN SELECT RAISE(ABORT, 'outbox failed'); END",
  );
  await expect(client.call("settings.update", { ...identity, value: 3 })).rejects.toThrow(
    /internal/,
  );
  expect((await client.call("settings.get", identity)).setting?.value).toBe(2);
});

test("activity paginates without duplicates, preserves extra fields, and excludes tombstones", async () => {
  const { client, tasks, db } = setup();
  const { project } = await client.call("projects.create", { name: "Bottleneck", repoPath });
  const task = tasks.create({ projectId: project.id, title: "Activity", body: "" });
  for (let i = 0; i < 205; i++) tasks.update({ id: task.id, title: `Activity ${i}` });
  const first = (await client.call("events.list", { taskId: task.id })).events;
  const second = (await client.call("events.list", { taskId: task.id, afterId: first.at(-1)!.id }))
    .events;
  const third = (await client.call("events.list", { taskId: task.id, afterId: second.at(-1)!.id }))
    .events;
  expect([first.length, second.length, third.length]).toEqual([100, 100, 6]);
  const ids = [...first, ...second, ...third].map((event) => event.id);
  expect(new Set(ids).size).toBe(206);
  expect(ids).toEqual([...ids].sort());
  db.prepare("UPDATE events SET extra = ? WHERE id = ?").run(
    JSON.stringify({ futureField: true }),
    first[0]!.id,
  );
  expect(
    (await client.call("events.list", { taskId: task.id, limit: 1 })).events[0]?.["futureField"],
  ).toBe(true);
  db.prepare("UPDATE events SET deleted_at = ? WHERE id = ?").run(Date.now(), first[0]!.id);
  expect((await client.call("events.list", { taskId: task.id, limit: 1 })).events[0]?.id).toBe(
    first[1]!.id,
  );
  await expect(client.call("events.list", { taskId: uuidv7() })).rejects.toThrow(/not_found/);
});

test("activity opens at the latest page, pages backward, and catches up independently", async () => {
  const { client, tasks, db } = setup();
  const { project } = await client.call("projects.create", { name: "Bottleneck", repoPath });
  const task = tasks.create({ projectId: project.id, title: "Activity", body: "" });
  for (let i = 0; i < 205; i++) tasks.update({ id: task.id, title: `Activity ${i}` });
  const all = (await client.call("events.list", { taskId: task.id, limit: 500 })).events;
  const latest = (await client.call("events.list", { taskId: task.id, order: "desc" })).events;
  expect(latest).toEqual(all.slice(-100).reverse());

  // Live output added while reading history must not disturb either cursor.
  for (let i = 0; i < 105; i++) tasks.update({ id: task.id, title: `New output ${i}` });
  const older = (
    await client.call("events.list", {
      taskId: task.id,
      order: "desc",
      beforeId: latest.at(-1)!.id,
    })
  ).events;
  const oldest = (
    await client.call("events.list", {
      taskId: task.id,
      order: "desc",
      beforeId: older.at(-1)!.id,
    })
  ).events;
  expect([latest.length, older.length, oldest.length]).toEqual([100, 100, 6]);
  expect([...latest, ...older, ...oldest]).toEqual([...all].reverse());
  expect(
    (
      await client.call("events.list", {
        taskId: task.id,
        order: "desc",
        beforeId: oldest.at(-1)!.id,
      })
    ).events,
  ).toEqual([]);

  const newer = (await client.call("events.list", { taskId: task.id, afterId: latest[0]!.id }))
    .events;
  const rest = (await client.call("events.list", { taskId: task.id, afterId: newer.at(-1)!.id }))
    .events;
  expect([newer.length, rest.length]).toEqual([100, 5]);
  const combined = [...newer, ...rest];
  const refreshed = (await client.call("events.list", { taskId: task.id, limit: 500 })).events;
  expect(combined).toEqual(refreshed.slice(all.length));

  // Both cursors are exclusive and can bound a window in either order.
  const bounds = { taskId: task.id, afterId: all[9]!.id, beforeId: all[13]!.id };
  expect((await client.call("events.list", bounds)).events).toEqual(all.slice(10, 13));
  expect((await client.call("events.list", { ...bounds, order: "desc" })).events).toEqual(
    all.slice(10, 13).reverse(),
  );
  tasks.create({ projectId: project.id, title: "Another task", body: "" });
  db.prepare("UPDATE events SET extra = ? WHERE id = ?").run(
    JSON.stringify({ futureField: true }),
    rest.at(-1)!.id,
  );
  const tail = { taskId: task.id, order: "desc", limit: 1 } as const;
  expect((await client.call("events.list", tail)).events[0]?.["futureField"]).toBe(true);
  db.prepare("UPDATE events SET deleted_at = ? WHERE id = ?").run(Date.now(), rest.at(-1)!.id);
  expect((await client.call("events.list", tail)).events[0]?.id).toBe(rest.at(-2)!.id);
});

test("an empty workspace can create a project, save defaults, create a task, and reopen", async () => {
  const path = join(root, "reopen.db");
  const first = setup(path);
  expect((await first.client.call("projects.list", {})).projects).toEqual([]);
  const { project } = await first.client.call("projects.create", { name: "Bottleneck", repoPath });
  const identity = { scope: "app" as const, projectId: null, key: "agent.defaults" };
  await first.client.call("settings.update", {
    ...identity,
    value: { provider: "codex", model: "test-model", effortLevel: "high" },
  });
  const { task } = await first.client.call("tasks.create", {
    projectId: project.id,
    title: "Build Bottleneck",
    body: "Use defaults",
    provider: null,
  });
  await first.client.call("tasks.update", { id: task.id, status: "queued" });
  first.db.close();
  databases.splice(databases.indexOf(first.db), 1);
  const reopened = setup(path);
  expect(reopened.deviceId).toBe(first.deviceId);
  expect((await reopened.client.call("projects.get", { id: project.id })).project).toEqual(project);
  expect((await reopened.client.call("settings.get", identity)).setting?.value).toMatchObject({
    model: "test-model",
  });
  expect((await reopened.client.call("tasks.get", { id: task.id })).task.status).toBe("queued");
  expect(
    (await reopened.client.call("events.list", { taskId: task.id })).events.map(
      (event) => event.kind,
    ),
  ).toEqual(["task.created", "task.status_changed"]);
});

test("provider model and effort choices survive switching agents and reopening SQLite", async () => {
  const path = join(root, "provider-defaults.db");
  const first = setup(path);
  const identity = { scope: "app" as const, projectId: null, key: "agent.defaults" };
  const codex = { provider: "codex" as const, model: "codex-model", effortLevel: "xhigh" };
  // Start with the existing single-provider setting format.
  await first.client.call("settings.update", { ...identity, value: codex });
  const previous = (await first.client.call("settings.get", identity)).setting!.value;
  const claude = {
    ...selectDefaultProvider(readDefaults(previous), "claude"),
    model: "claude-model",
    effortLevel: "high",
  };
  await first.client.call("settings.update", {
    ...identity,
    value: defaultsValue(previous, claude),
  });
  first.db.close();
  databases.splice(databases.indexOf(first.db), 1);

  const reopened = setup(path);
  const stored = (await reopened.client.call("settings.get", identity)).setting!.value;
  const restored = readDefaults(stored);
  expect(restored).toMatchObject({
    provider: "claude",
    model: "claude-model",
    effortLevel: "high",
  });
  const switched = selectDefaultProvider(restored, "codex");
  expect(switched).toMatchObject(codex);
  await reopened.client.call("settings.update", {
    ...identity,
    value: defaultsValue(stored, switched),
  });
  const savedAgain = (await reopened.client.call("settings.get", identity)).setting!.value;
  expect(selectDefaultProvider(readDefaults(savedAgain), "claude")).toMatchObject({
    provider: "claude",
    model: "claude-model",
    effortLevel: "high",
  });
});

test("public task replies queue review/done tasks and append separate messages without editing intent", async () => {
  const { client } = setup();
  const { project } = await client.call("projects.create", { name: "Reply fixture", repoPath });
  const { task } = await client.call("tasks.create", {
    projectId: project.id,
    title: "Original title",
    body: "Original prompt",
  });
  await client.call("tasks.update", { id: task.id, status: "pending_approval" });
  for (const message of ["Please change the spacing.", "Keep the existing colors."]) {
    const result = await client.call("tasks.respond", { id: task.id, message });
    expect(result.task).toMatchObject({
      status: "queued",
      title: "Original title",
      body: "Original prompt",
    });
  }
  await client.call("tasks.update", { id: task.id, status: "done" });
  expect(
    (await client.call("tasks.respond", { id: task.id, message: "Another iteration." })).task
      .status,
  ).toBe("queued");
  const { events } = await client.call("events.list", { taskId: task.id });
  expect(
    events.filter((event) => event.kind === "user.message").map((event) => event.message),
  ).toEqual(["Please change the spacing.", "Keep the existing colors.", "Another iteration."]);
  await expect(client.call("tasks.respond", { id: task.id, message: "  " })).rejects.toThrow(
    /message/,
  );
  const citations = [{ excerpt: "The plan", comment: "Why?" }];
  await client.call("tasks.respond", { id: task.id, message: "", citations });
  const cited = await client.call("events.list", { taskId: task.id });
  expect(cited.events.filter((event) => event.kind === "user.message").at(-1)?.data).toEqual({
    citations,
  });
  await client.call("tasks.delete", { id: task.id });
  await expect(
    client.call("tasks.respond", { id: task.id, message: "Deleted task" }),
  ).rejects.toThrow(/not_found/);
});

test("new projects copy the defaults, with worktrees off outside Git", async () => {
  const { client, settings } = setup();
  const config = async (path: string) => {
    const { project } = await client.call("projects.create", { name: "New", repoPath: path });
    return settings.get({ scope: "project", projectId: project.id, key: "execution.worktree" })
      ?.value;
  };
  expect(await config(repoPath)).toBeUndefined();
  settings.update({
    scope: "app",
    projectId: null,
    key: "projects.defaults",
    value: { enabled: true, conventionalCommits: true, epicBranchPattern: "epic/{title}" },
  });
  const copied = { conventionalCommits: true, epicBranchPattern: "epic/{title}" };
  expect(await config(repoPath)).toMatchObject({ ...copied, enabled: true });
  expect(await config(extraPath)).toMatchObject({ ...copied, enabled: false });
});
