import { createExecutionPermissions } from "./permissions.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuidv7 } from "#schema";
import { afterEach, expect, test, vi } from "vitest";

import type { AgentAdapter, SessionEvent, SessionRequest, SessionResult } from "../agents/types.js";
import { executionKey, executionLimitsKey } from "../../shared/execution.js";
import { formatEpicReference, formatTaskReference } from "../../shared/task-references.js";
import { openDatabase, transaction, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createHandlers } from "../handlers.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createTasksRepository } from "../repositories/tasks.js";
import { createSettingsService } from "../services/settings.js";
import { createTasksService } from "../services/tasks.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createDispatcher } from "./dispatcher.js";
import { savedCache, saveCache } from "./resume-cache.js";
import { createExecutionStore } from "./store.js";

const databases: Database[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fakeAdapter() {
  const started: {
    request: SessionRequest;
    event: (event: SessionEvent) => void;
    finish: (result: SessionResult) => void;
    cancel: ReturnType<typeof vi.fn>;
  }[] = [];
  const adapter: AgentAdapter = {
    start(request, event) {
      let finish!: (result: SessionResult) => void;
      const done = new Promise<SessionResult>((resolve) => {
        finish = resolve;
      });
      const cancel = vi.fn();
      started.push({ request, event, finish, cancel });
      return { done, cancel };
    },
  };
  return { adapter, started };
}

function setup(path = ":memory:") {
  const db = openDatabase(path);
  databases.push(db);
  migrate(db, migrations);
  const deviceId = uuidv7();
  const tasks = createTasksService(db, deviceId);
  const settings = createSettingsService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, settings);
  const { adapter, started } = fakeAdapter();
  const report = vi.fn();
  const notify = vi.fn();
  const dispatcher = createDispatcher(store, adapter, report, notify);
  // These tests drive each tick explicitly; pending fake children are closed in cleanup.
  const project = () => {
    const id = uuidv7(),
      timestamp = Date.now();
    return createProjectsRepository(db).insert(
      {
        id,
        name: "Repo",
        defaultBranch: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        deletedAt: null,
        deviceId,
      },
      {
        projectId: id,
        deviceId,
        repoPath: "/fixture/repo",
        extraDirectoryPaths: ["/fixture/extra"],
        updatedAt: timestamp,
      },
    );
  };
  const firstProject = project();
  const draft = (projectId = firstProject.id) =>
    tasks.create({ projectId, title: "Build it", body: "Make the requested changes." });
  const queue = (projectId = firstProject.id) => {
    const task = draft(projectId);
    tasks.update({ id: task.id, status: "queued" });
    return task;
  };
  return {
    db,
    deviceId,
    tasks,
    settings,
    store,
    dispatcher,
    started,
    report,
    notify,
    project,
    firstProject,
    draft,
    queue,
  };
}

const success = { ok: true, cancelled: false, message: "Implemented and tested" };
const cancelled = { ok: false, cancelled: true, message: "Codex stopped" };
async function complete(fixture: ReturnType<typeof setup>, index: number, result = success) {
  fixture.started[index]!.finish(result);
  await Promise.resolve();
}

test("queued tasks can change project and agent specs before their first run", async () => {
  const f = setup();
  const target = f.project();
  const task = f.queue();
  f.tasks.update({
    id: task.id,
    projectId: target.id,
    provider: "claude",
    model: "opus",
    effortLevel: "high",
  });
  f.dispatcher.tick();
  expect(f.store.runs.list({ taskId: task.id })[0]).toMatchObject({
    provider: "claude",
    model: "opus",
    effort: { level: "high" },
  });
  expect(f.tasks.get(task.id).projectId).toBe(target.id);
  await complete(f, 0);
});

test("started tasks keep their project across restart while effort remains editable between turns", async () => {
  const f = setup();
  const target = f.project();
  const task = f.queue();
  f.dispatcher.tick();
  const before = f.tasks.get(task.id);
  expect(() => f.tasks.update({ id: task.id, projectId: target.id })).toThrow(
    /project cannot change/,
  );
  expect(() => f.tasks.update({ id: task.id, effortLevel: "high" })).toThrow(/current turn/);
  expect(f.tasks.get(task.id)).toEqual(before);
  await complete(f, 0);
  const restarted = createTasksService(f.db, f.deviceId);
  expect(() => restarted.update({ id: task.id, projectId: target.id })).toThrow(
    /project cannot change/,
  );
  expect(restarted.update({ id: task.id, effortLevel: "high" }).effortLevel).toBe("high");
  createTaskRepliesService(f.db, f.deviceId, restarted).submit({
    id: task.id,
    message: "Try again with more effort",
  });
  expect(() => restarted.update({ id: task.id, effortLevel: "low" })).toThrow(/current turn/);
  f.dispatcher.tick();
  expect(f.started[1]!.request.effort).toBe("high");
  await complete(f, 1);
});

test("rebuild idle checks include live and stopping processes until their exit is persisted", async () => {
  const f = setup();
  expect(f.dispatcher.isIdle()).toBe(true);
  const task = f.queue();
  f.dispatcher.tick();
  expect(f.dispatcher.isIdle()).toBe(false);
  f.tasks.update({ id: task.id, status: "draft" });
  f.dispatcher.tick();
  expect(f.tasks.get(task.id).status).toBe("draft");
  expect(f.dispatcher.isIdle()).toBe(false);
  await complete(f, 0, cancelled);
  expect(f.dispatcher.isIdle()).toBe(true);
});

test("rebuild idle checks include persisted attempts that this dispatcher doesn't own", () => {
  const f = setup();
  const task = f.queue();
  const { run } = f.store.start(task);
  expect(f.dispatcher.isIdle()).toBe(false);
  f.store.finish(run.id, success);
  expect(f.dispatcher.isIdle()).toBe(true);
});

test("queueing through the real handler starts Codex, persists output/usage, and reaches review", async () => {
  const f = setup();
  const task = f.draft();
  const handlers = createHandlers({
    appVersion: "0.0.0",
    projects: {} as never,
    tasks: f.tasks,
    settings: f.settings,
    events: createEventsRepository(f.db),
    runs: f.store.runs,
    onTasksChanged: f.dispatcher.tick,
  });
  const result = await handlers["tasks.update"]!({ id: task.id, status: "queued" });
  expect(result.task.status).toBe("working");
  expect(f.started).toHaveLength(1);
  expect(f.started[0]!.request).toMatchObject({
    cwd: "/fixture/repo",
    extraDirectories: ["/fixture/extra"],
    sandbox: "workspace-write",
    prompt: "Make the requested changes.",
  });
  f.started[0]!.event({ kind: "run.session", message: "Started", sessionId: "codex-thread" });
  f.started[0]!.event({ kind: "agent.message", message: "Edited the files" });
  f.started[0]!.event({
    kind: "run.usage",
    message: "Tokens",
    tokens: { input: 10, output: 5, total: 15 },
  });
  await complete(f, 0);
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  expect((await handlers["runs.list"]!({})).runs[0]).toMatchObject({
    status: "exited",
    exitReason: "completed",
    sessionId: "codex-thread",
    tokens: { total: 15 },
  });
  expect(
    createEventsRepository(f.db)
      .list({ taskId: task.id })
      .some((event) => event.message === "Edited the files"),
  ).toBe(true);
  expect(
    f.db.prepare("SELECT count(*) AS count FROM change_log WHERE entity = 'run'").get()?.["count"],
  ).toBeGreaterThanOrEqual(4);
  expect(f.report).not.toHaveBeenCalled();
});

test("manual Working movement requests a queued run rather than faking a process", async () => {
  const f = setup();
  const first = f.queue(),
    second = f.draft();
  f.dispatcher.tick();
  const handlers = createHandlers({
    appVersion: "0.0.0",
    projects: {} as never,
    tasks: f.tasks,
    settings: f.settings,
    events: createEventsRepository(f.db),
    runs: f.store.runs,
    onTasksChanged: f.dispatcher.tick,
  });
  expect((await handlers["tasks.update"]!({ id: second.id, status: "working" })).task.status).toBe(
    "queued",
  );
  expect(f.tasks.get(first.id).status).toBe("working");
  await complete(f, 0);
  expect(f.started).toHaveLength(2);
  await complete(f, 1);
});

test("global and project concurrency hold, and repeated ticks never double launch", async () => {
  const f = setup();
  f.settings.update({
    scope: "app",
    projectId: null,
    key: executionLimitsKey,
    value: { global: 2, perProject: 1 },
  });
  const first = f.queue(),
    sameProject = f.queue();
  const other = f.queue(f.project().id),
    third = f.queue(f.project().id);
  for (let i = 0; i < 5; i++) f.dispatcher.tick();
  expect(f.started).toHaveLength(2);
  expect(f.tasks.get(first.id).status).toBe("working");
  expect(f.tasks.get(other.id).status).toBe("working");
  expect(f.tasks.get(sameProject.id).status).toBe("queued");
  expect(f.tasks.get(third.id).status).toBe("queued");
  await complete(f, 0);
  expect(f.started).toHaveLength(3);
  await complete(f, 1);
  await complete(f, 2);
  await complete(f, 3);
});

test("by default only the project limit holds", async () => {
  const f = setup();
  const tasks = Array.from({ length: 6 }, () => f.queue(f.project().id));
  const second = f.queue(tasks[0]!.projectId);
  f.dispatcher.tick();
  expect(f.started).toHaveLength(6);
  expect(f.tasks.get(second.id).status).toBe("queued");
  for (let index = 0; index < 7; index++) await complete(f, index);
});

test.each(["draft", "queued", "deleted"])(
  "moving to %s stops a run and holds its slot until close",
  async (status) => {
    const f = setup();
    const task = f.queue(),
      next = f.queue();
    f.dispatcher.tick();
    if (status === "deleted") f.tasks.archive(task.id);
    else f.tasks.update({ id: task.id, status: status as "draft" | "queued" });
    f.dispatcher.tick();
    f.dispatcher.tick();
    expect(f.started[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(f.started).toHaveLength(1);
    expect(f.store.active()).toHaveLength(1);
    await complete(f, 0, cancelled);
    expect(f.started).toHaveLength(2);
    if (status !== "queued") expect(f.tasks.get(next.id).status).toBe("working");
    await complete(f, 1);
    if (f.started.length === 3) await complete(f, 2);
  },
);

test("project defaults and task overrides are captured at queue entry with per-task access", async () => {
  const f = setup();
  f.settings.update({
    scope: "app",
    projectId: null,
    key: "agent.defaults",
    value: { provider: "codex", model: "app-model", effortLevel: "low" },
  });
  f.settings.update({
    scope: "project",
    projectId: f.firstProject.id,
    key: "agent.defaults",
    value: { model: "project-model" },
  });
  const first = f.queue();
  f.tasks.update({ id: first.id, effortLevel: "high" });
  f.settings.update({
    scope: "project",
    projectId: first.projectId,
    key: executionKey(first.id),
    value: { sandbox: "read-only" },
  });
  f.dispatcher.tick();
  expect(f.started[0]!.request).toMatchObject({
    model: "project-model",
    effort: "high",
    sandbox: "read-only",
  });
  expect(f.store.runs.list()[0]).toMatchObject({
    model: "project-model",
    effort: { level: "high" },
  });
  await complete(f, 0);
});

test("changing defaults affects the next queue entry without changing cards already queued", async () => {
  const f = setup();
  const identity = { scope: "app" as const, projectId: null, key: "agent.defaults" };
  f.settings.update({
    ...identity,
    value: { provider: "codex", model: "original", effortLevel: "low" },
  });
  const first = f.queue();
  const later = f.draft();
  f.settings.update({
    ...identity,
    value: { provider: "claude", model: "next", effortLevel: "high" },
  });
  expect(f.tasks.get(first.id)).toMatchObject({
    provider: "codex",
    model: "original",
    effortLevel: "low",
  });
  expect(f.tasks.get(later.id)).toMatchObject({ provider: null, model: null });
  f.tasks.update({ id: later.id, status: "queued" });
  expect(f.tasks.get(later.id)).toMatchObject({
    provider: "claude",
    model: "next",
    effortLevel: "high",
  });
  f.dispatcher.tick();
  expect(f.started[0]!.request).toMatchObject({ model: "original", effort: "low" });
  await complete(f, 0);
  expect(f.started[1]!.request).toMatchObject({ model: "next", effort: "high" });
  await complete(f, 1);
});

test("assigned CLI defaults stay unset through settings changes, restarts, and follow-ups", async () => {
  const f = setup();
  const task = f.queue();
  f.settings.update({
    scope: "app",
    projectId: null,
    key: "agent.defaults",
    value: { provider: "claude", model: "new-default", effortLevel: "high" },
  });
  createTasksService(f.db, f.deviceId);
  f.dispatcher.tick();
  expect(f.started[0]!.request).toMatchObject({ model: null, effort: null });
  expect(f.store.runs.list({ taskId: task.id })[0]).toMatchObject({
    provider: "codex",
    model: "cli-default",
  });
  await complete(f, 0);
  createTaskRepliesService(f.db, f.deviceId, f.tasks).submit({ id: task.id, message: "Continue" });
  f.dispatcher.tick();
  expect(f.started[1]!.request).toMatchObject({ model: null, effort: null });
  expect(() => f.tasks.update({ id: task.id, model: "new-default" })).toThrow(/current turn/);
  await complete(f, 1);
});

test.each(["working", "draft", "needs_input", "pending_approval", "done"] as const)(
  "a started task keeps its agent in %s, and its model through retries and follow-ups",
  async (status) => {
    const f = setup();
    const task = f.draft();
    f.tasks.update({ id: task.id, status: "queued", provider: "codex", model: "original" });
    f.dispatcher.tick();
    if (status !== "working") {
      await complete(f, 0);
      f.tasks.update({
        id: task.id,
        status,
        needsInputReason: status === "needs_input" ? "question" : null,
      });
    }
    const before = f.tasks.get(task.id);
    const eventCount = createEventsRepository(f.db).list({ taskId: task.id }).length;
    // The model can change between turns, but not during one.
    if (status === "working")
      for (const patch of [{ model: "changed" }, { model: null }])
        expect(() => f.tasks.update({ id: task.id, status: "queued", ...patch })).toThrow(
          /current turn/,
        );
    for (const provider of [null, "opencode", "antigravity"] as const)
      expect(() => f.tasks.update({ id: task.id, status: "queued", provider })).toThrow(
        provider ? /can only move to/ : /needs an agent/,
      );
    expect(f.tasks.get(task.id)).toEqual(before);
    expect(createEventsRepository(f.db).list({ taskId: task.id })).toHaveLength(eventCount);
    f.settings.update({
      scope: "app",
      projectId: null,
      key: "agent.defaults",
      value: { provider: "claude", model: "changed" },
    });
    if (status === "working") await complete(f, 0);
    f.tasks.update({
      id: task.id,
      status: "queued",
      provider: "codex",
      model: "original",
      title: "Edited title",
    });
    f.dispatcher.tick();
    expect(f.started[1]!.request.model).toBe("original");
    await complete(f, 1);
  },
);

test("model overrides can still be changed before the first run", async () => {
  const f = setup();
  const task = f.queue();
  f.tasks.update({ id: task.id, model: "selected-before-start" });
  f.dispatcher.tick();
  expect(f.started[0]!.request.model).toBe("selected-before-start");
  await complete(f, 0);
});

test("legacy queued cards capture defaults and started cards retain the first recorded model", async () => {
  const f = setup();
  const started = f.queue();
  f.tasks.update({ id: started.id, model: "recorded-model" });
  f.dispatcher.tick();
  await complete(f, 0);
  const queued = f.queue();
  // Simulate cards written by the previous version, without queue assignments.
  f.db.prepare("UPDATE events SET data = '{}' WHERE task_id IN (?, ?)").run(started.id, queued.id);
  const records = createTasksRepository(f.db);
  for (const id of [started.id, queued.id])
    records.save({ ...f.tasks.get(id), provider: null, model: null });
  f.settings.update({
    scope: "app",
    projectId: null,
    key: "agent.defaults",
    value: { provider: "claude", model: "current-default" },
  });
  const reopened = createTasksService(f.db, f.deviceId);
  expect(reopened.get(started.id)).toMatchObject({ provider: "codex", model: "recorded-model" });
  expect(reopened.get(queued.id)).toMatchObject({ provider: "claude", model: "current-default" });
  const before = createEventsRepository(f.db).list({ taskId: queued.id });
  createTasksService(f.db, f.deviceId);
  expect(createEventsRepository(f.db).list({ taskId: queued.id })).toEqual(before);
});

test("missing repositories and unsupported providers surface actionable errors instead of stalling", () => {
  const f = setup();
  const task = f.queue();
  f.db.prepare("DELETE FROM project_device_local").run();
  f.dispatcher.tick();
  expect(f.tasks.get(task.id)).toMatchObject({
    status: "needs_input",
    needsInputReason: "question",
  });
  expect(createEventsRepository(f.db).list({ taskId: task.id }).at(-1)?.message).toMatch(
    /no repository/,
  );
  const unsupported = f.queue();
  f.tasks.update({ id: unsupported.id, provider: "custom" });
  // Restore the folder so provider validation, rather than folder lookup, fails.
  f.db
    .prepare("INSERT INTO project_device_local VALUES (?, ?, ?, ?, ?)")
    .run(f.firstProject.id, f.deviceId, "/fixture/repo", "[]", Date.now());
  f.dispatcher.tick();
  expect(createEventsRepository(f.db).list({ taskId: unsupported.id }).at(-1)?.message).toMatch(
    /Select a supported agent/,
  );
  expect(f.started).toHaveLength(0);
});

test("an authentication failure is persisted and does not automatically retry", async () => {
  const f = setup(),
    task = f.queue();
  f.dispatcher.tick();
  await complete(f, 0, {
    ok: false,
    cancelled: false,
    message: "Authentication failed. Run codex login.",
  });
  for (let i = 0; i < 3; i++) f.dispatcher.tick();
  expect(f.tasks.get(task.id)).toMatchObject({ status: "needs_input", needsInputReason: "auth" });
  expect(f.store.runs.list()[0]?.exitReason).toBe("error");
  expect(f.started).toHaveLength(1);
});

test("a finished turn notifies with the task and project names", async () => {
  const f = setup();
  f.queue();
  f.dispatcher.tick();
  expect(f.notify).not.toHaveBeenCalled();
  await complete(f, 0);
  expect(f.notify).toHaveBeenCalledTimes(1);
  expect(f.notify).toHaveBeenCalledWith({
    kind: "completed",
    taskTitle: "Build it",
    projectName: "Repo",
    reason: null,
  });
});

test("a failed turn notifies with the reason the task needs input", async () => {
  const f = setup();
  f.queue();
  f.dispatcher.tick();
  await complete(f, 0, { ok: false, cancelled: false, message: "Authentication failed." });
  expect(f.notify).toHaveBeenCalledTimes(1);
  expect(f.notify).toHaveBeenCalledWith({
    kind: "needs_input",
    taskTitle: "Build it",
    projectName: "Repo",
    reason: "auth",
  });
});

test("a task that cannot start notifies that it needs input", () => {
  const f = setup();
  f.queue();
  f.db.prepare("DELETE FROM project_device_local").run();
  f.dispatcher.tick();
  expect(f.notify).toHaveBeenCalledTimes(1);
  expect(f.notify).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "needs_input", reason: "question" }),
  );
});

test("cancelled turns and turns that continue with a queued reply stay silent", async () => {
  const f = setup();
  const task = f.queue();
  const replies = createTaskRepliesService(f.db, f.deviceId, f.tasks);
  f.dispatcher.tick();
  replies.submit({ id: task.id, message: "Also fix spacing." });
  await complete(f, 0);
  expect(f.started).toHaveLength(2);
  await complete(f, 1, cancelled);
  expect(f.notify).not.toHaveBeenCalled();
});

test("recovered crashes stay silent because the board already shows them", () => {
  const f = setup();
  const task = f.queue();
  const { run } = f.store.start(task);
  expect(f.store.finish(run.id, success, true)).toBeNull();
  expect(f.notify).not.toHaveBeenCalled();
});

test("a failing notifier is reported without losing the task state or other results", async () => {
  const f = setup();
  f.notify.mockImplementationOnce(() => {
    throw new Error("no notification daemon");
  });
  const first = f.queue(),
    second = f.queue(f.project().id);
  f.dispatcher.tick();
  await complete(f, 0);
  await complete(f, 1);
  expect(f.report).toHaveBeenCalledWith(
    expect.objectContaining({ message: "no notification daemon" }),
  );
  expect(f.tasks.get(first.id).status).toBe("pending_approval");
  expect(f.tasks.get(second.id).status).toBe("pending_approval");
  expect(f.notify).toHaveBeenCalledTimes(2);
});

test("claim and finalization roll back task, run, activity, and outbox together", () => {
  const f = setup(),
    task = f.queue();
  f.db.exec(
    "CREATE TRIGGER reject_run BEFORE INSERT ON change_log WHEN NEW.entity = 'run' BEGIN SELECT RAISE(ABORT, 'outbox failed'); END",
  );
  expect(() => f.store.start(task)).toThrow(/outbox failed/);
  expect(f.store.runs.list()).toHaveLength(0);
  expect(f.tasks.get(task.id).status).toBe("queued");
  expect(
    f.settings.get({ scope: "project", projectId: task.projectId, key: executionKey(task.id) }),
  ).toBeNull();
  f.db.exec("DROP TRIGGER reject_run");
  const { run } = f.store.start(task);
  f.db.exec(
    "CREATE TRIGGER reject_event BEFORE INSERT ON events WHEN NEW.kind = 'run.exited' BEGIN SELECT RAISE(ABORT, 'event failed'); END",
  );
  expect(() => f.store.finish(run.id, success)).toThrow(/event failed/);
  expect(f.store.runs.list()[0]?.status).toBe("running");
  expect(f.tasks.get(task.id).status).toBe("working");
});

test("restart recovery marks abandoned runs crashed and never silently resumes them", () => {
  const root = mkdtempSync(join(tmpdir(), "bottleneck-recovery-"));
  roots.push(root);
  const path = join(root, "bottleneck.db");
  const f = setup(path),
    task = f.queue();
  const { run } = f.store.start(task);
  f.db.close();
  databases.splice(databases.indexOf(f.db), 1);
  const db = openDatabase(path);
  databases.push(db);
  const tasks = createTasksService(db, f.deviceId),
    settings = createSettingsService(db, f.deviceId);
  const store = createExecutionStore(db, f.deviceId, tasks, settings);
  store.recover();
  store.recover();
  expect(store.runs.list()[0]).toMatchObject({
    id: run.id,
    status: "exited",
    exitReason: "crashed",
  });
  expect(tasks.get(task.id)).toMatchObject({ status: "needs_input", needsInputReason: "question" });
  expect(
    createEventsRepository(db)
      .list({ taskId: task.id })
      .filter((event) => event.kind === "run.exited"),
  ).toHaveLength(1);
});

test("startup also repairs manually advanced Working cards without a run", () => {
  const f = setup(),
    task = f.draft();
  f.tasks.update({ id: task.id, status: "working" });
  f.store.recover();
  expect(f.tasks.get(task.id).status).toBe("needs_input");
  expect(f.store.runs.list()).toHaveLength(0);
});

test("shutdown cancels every child, waits for close, and starts no queued tasks", async () => {
  const f = setup();
  f.queue();
  const queued = f.queue();
  f.dispatcher.tick();
  let stopped = false;
  const stopping = f.dispatcher.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  expect(f.started[0]!.cancel).toHaveBeenCalledTimes(1);
  await complete(f, 0, cancelled);
  await stopping;
  expect(f.store.active()).toHaveLength(0);
  expect(f.tasks.get(queued.id).status).toBe("queued");
  expect(f.started).toHaveLength(1);
});

test("nested service transactions roll back with their outer transaction", () => {
  const f = setup();
  expect(() =>
    transaction(f.db, () => {
      f.draft();
      throw new Error("outer failed");
    }),
  ).toThrow("outer failed");
  expect(f.tasks.list()).toHaveLength(0);
  expect(f.db.prepare("SELECT count(*) AS count FROM events").get()?.["count"]).toBe(0);
});

test("recovery never duplicates or kills a remembered process that may still be alive", () => {
  const f = setup(),
    task = f.queue(),
    next = f.queue();
  const { run } = f.store.start(task);
  // Use this test's live PID to prove recovery only checks, never sends a stop signal.
  f.store.rememberProcess(run.id, process.pid);
  f.store.recover();
  f.dispatcher.tick();
  expect(f.store.runs.get(run.id)?.status).toBe("needs_input");
  expect(f.tasks.get(task.id).status).toBe("needs_input");
  expect(f.tasks.get(next.id).status).toBe("queued");
  expect(f.started).toHaveLength(0);
  f.db.prepare("DELETE FROM meta WHERE key = ?").run(`execution.process.${run.id}`);
  f.dispatcher.tick();
  expect(f.store.runs.get(run.id)?.exitReason).toBe("crashed");
  expect(f.started).toHaveLength(1);
  f.started[0]!.finish(success);
});

test("a follow-up preserves task intent and resumes the reviewed session", async () => {
  const f = setup();
  const task = f.queue();
  const replies = createTaskRepliesService(f.db, f.deviceId, f.tasks);
  f.dispatcher.tick();
  f.started[0]!.event({
    kind: "run.session",
    message: "Session started",
    sessionId: "saved-session",
  });
  await complete(f, 0);
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  replies.submit({ id: task.id, message: "  Make the button smaller.  " });
  expect(f.tasks.get(task.id)).toMatchObject({
    title: task.title,
    body: task.body,
    status: "queued",
  });
  f.dispatcher.tick();
  expect(f.started[1]!.request).toMatchObject({
    resumeSessionId: "saved-session",
    prompt: "Make the button smaller.",
  });
  expect(f.store.runs.list({ taskId: task.id })[1]?.sessionId).toBe("saved-session");
  await complete(f, 1);
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  f.tasks.update({ id: task.id, status: "done" });
  replies.submit({ id: task.id, message: "One more change after marking done." });
  f.dispatcher.tick();
  expect(f.started[2]!.request).toMatchObject({
    resumeSessionId: "saved-session",
    prompt: "One more change after marking done.",
  });
  const messages = createEventsRepository(f.db)
    .list({ taskId: task.id })
    .filter((event) => event.kind === "user.message");
  expect(messages.map((event) => event.message)).toEqual([
    "Make the button smaller.",
    "One more change after marking done.",
  ]);
  await complete(f, 2);
});

test("messages sent while working wait for the turn and run together exactly once", async () => {
  const f = setup();
  const task = f.queue();
  const replies = createTaskRepliesService(f.db, f.deviceId, f.tasks);
  f.dispatcher.tick();
  f.started[0]!.event({
    kind: "run.session",
    message: "Session started",
    sessionId: "working-session",
  });
  replies.submit({ id: task.id, message: "Also fix spacing." });
  replies.submit({ id: task.id, message: "And check keyboard focus." });
  f.dispatcher.tick();
  expect(f.started).toHaveLength(1);
  expect(f.started[0]!.cancel).not.toHaveBeenCalled();
  expect(f.tasks.get(task.id).status).toBe("working");
  await complete(f, 0);
  expect(f.started).toHaveLength(2);
  expect(f.started[1]!.request).toMatchObject({
    resumeSessionId: "working-session",
    prompt: "Also fix spacing.\n\nAnd check keyboard focus.",
  });
  await complete(f, 1);
  f.dispatcher.tick();
  expect(f.started).toHaveLength(2);
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
});

test("compaction holds the session without advancing the pending reply cursor", async () => {
  const f = setup();
  const task = f.queue();
  f.dispatcher.tick();
  await expect(f.dispatcher.compact(task.id)).rejects.toThrow(/idle/);
  f.started[0]!.event({
    kind: "run.session",
    message: "Session started",
    sessionId: "saved-session",
  });
  await complete(f, 0);

  const compacted = f.dispatcher.compact(task.id);
  expect(f.started[1]!.request).toMatchObject({
    resumeSessionId: "saved-session",
    compact: true,
    sandbox: "read-only",
    prompt: "",
  });
  expect(f.started[1]!.request.images).toBeUndefined();
  await expect(f.dispatcher.compact(task.id)).rejects.toThrow(/idle/);
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  expect(f.store.runs.list({ taskId: task.id })).toHaveLength(1);

  createTaskRepliesService(f.db, f.deviceId, f.tasks).submit({
    id: task.id,
    message: "Follow up after compaction.",
  });
  f.dispatcher.tick();
  expect(f.started).toHaveLength(2);
  f.started[1]!.event({
    kind: "run.usage",
    message: "Codex usage updated",
    context: { used: 20, limit: 100 },
  });
  await complete(f, 1);
  await compacted;
  expect(savedCache(f.db, task.id, f.deviceId, "codex", "saved-session")).toBeNull();
  expect(f.started[2]!.request).toMatchObject({
    resumeSessionId: "saved-session",
    prompt: "Follow up after compaction.",
  });
  expect(createEventsRepository(f.db).list({ taskId: task.id })).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "agent.context_compacted" }),
      expect.objectContaining({ kind: "run.usage", data: { context: { used: 20, limit: 100 } } }),
    ]),
  );
  await complete(f, 2);
});

test("failed continuations retain the session and prompt for an explicit retry", async () => {
  const f = setup();
  const task = f.queue();
  const replies = createTaskRepliesService(f.db, f.deviceId, f.tasks);
  f.dispatcher.tick();
  f.started[0]!.event({
    kind: "run.session",
    message: "Session started",
    sessionId: "retry-session",
  });
  await complete(f, 0);
  replies.submit({ id: task.id, message: "Update the layout." });
  f.dispatcher.tick();
  await complete(f, 1, { ok: false, cancelled: false, message: "Connection failed" });
  f.dispatcher.tick();
  expect(f.started).toHaveLength(2);
  expect(f.tasks.get(task.id).status).toBe("needs_input");
  f.tasks.update({ id: task.id, status: "queued" });
  f.dispatcher.tick();
  expect(f.started[2]!.request).toMatchObject({
    resumeSessionId: "retry-session",
    prompt: "Update the layout.",
  });
  await complete(f, 2);
});

test.each([
  { kind: "task", format: formatTaskReference },
  { kind: "epic", format: formatEpicReference },
])(
  "explains $kind references to the agent without changing the saved prompt",
  async ({ kind, format }) => {
    const f = setup();
    const reference = format(f.draft().id);
    const body = `Review ${reference}.`;
    const task = f.tasks.create({ projectId: f.firstProject.id, title: "Review a task", body });
    f.tasks.update({ id: task.id, status: "queued" });
    f.dispatcher.tick();

    expect(f.started[0]!.request.prompt).toContain(`${body}\n\n`);
    expect(f.started[0]!.request.prompt).toContain(`refers to a Bottleneck ${kind}`);
    const events = createEventsRepository(f.db).list({ taskId: task.id });
    expect(events.find((event) => event.kind === "run.started")?.data["prompt"]).toBe(body);
    await complete(f, 0);
  },
);

test("without a saved session, a follow-up includes the original task and saved conversation", async () => {
  const f = setup();
  const task = f.queue();
  f.dispatcher.tick();
  f.started[0]!.event({ kind: "agent.message", message: "I changed the layout." });
  await complete(f, 0);
  createTaskRepliesService(f.db, f.deviceId, f.tasks).submit({
    id: task.id,
    message: "Adjust the spacing.",
  });
  f.dispatcher.tick();
  expect(f.started[1]!.request.resumeSessionId).toBeUndefined();
  expect(f.started[1]!.request.prompt).toContain(task.body);
  expect(f.started[1]!.request.prompt).toContain("Agent: I changed the layout.");
  expect(f.started[1]!.request.prompt).toContain("You: Adjust the spacing.");
  await complete(f, 1);
});

test("reply validation and transaction failure never enqueue or lose partial messages", () => {
  const f = setup();
  const task = f.draft();
  const replies = createTaskRepliesService(f.db, f.deviceId, f.tasks);
  expect(() => replies.submit({ id: task.id, message: "Hello" })).toThrow(/Queue/);
  f.tasks.update({ id: task.id, status: "pending_approval" });
  expect(() => replies.submit({ id: task.id, message: "   " })).toThrow(/reply/);
  f.db.exec(
    "CREATE TRIGGER reject_reply_log BEFORE INSERT ON change_log WHEN NEW.entity = 'event' BEGIN SELECT RAISE(ABORT, 'log unavailable'); END",
  );
  expect(() => replies.submit({ id: task.id, message: "Try again" })).toThrow(/log unavailable/);
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  expect(
    createEventsRepository(f.db)
      .list({ taskId: task.id })
      .some((event) => event.kind === "user.message"),
  ).toBe(false);
});

test("a persisted reply resumes after restarting the app's store", async () => {
  const root = mkdtempSync(join(tmpdir(), "bottleneck-reply-restart-"));
  roots.push(root);
  const path = join(root, "bottleneck.db");
  const f = setup(path);
  const task = f.queue();
  f.dispatcher.tick();
  f.started[0]!.event({
    kind: "run.session",
    message: "Session started",
    sessionId: "persisted-session",
  });
  await complete(f, 0);
  createTaskRepliesService(f.db, f.deviceId, f.tasks).submit({
    id: task.id,
    message: "Continue after reopening.",
  });
  f.db.close();
  databases.splice(databases.indexOf(f.db), 1);
  const db = openDatabase(path);
  databases.push(db);
  const tasks = createTasksService(db, f.deviceId);
  const store = createExecutionStore(db, f.deviceId, tasks, createSettingsService(db, f.deviceId));
  store.recover();
  const next = store.start(tasks.get(task.id));
  expect(next.request).toMatchObject({
    resumeSessionId: "persisted-session",
    prompt: "Continue after reopening.",
  });
  store.finish(next.run.id, success);
  expect(tasks.get(task.id).status).toBe("pending_approval");
});

test("OpenCode needs a separate unsandboxed opt-in for each task", async () => {
  const { db, tasks, settings, store, draft } = setup();
  const permissions = createExecutionPermissions(db, tasks, settings, store);
  const create = () =>
    tasks.update({ id: draft().id, provider: "opencode", model: "a/org/model", status: "queued" });
  const task = create();
  expect(() => store.start(task)).toThrow("without a sandbox");
  expect(store.runs.list({ taskId: task.id })).toHaveLength(0);
  await permissions.setMode(task.id, "openCodeNative");
  const { run, request } = store.start(task);
  expect(run.model).toBe("a/org/model");
  const session = permissions.begin(run, request);
  session.permissions!.ready("openCodeNative", false);
  expect(permissions.get(task.id)).toMatchObject({
    sandboxEnabled: false,
    effectiveMode: "openCodeNative",
  });
  expect(() => store.start(create())).toThrow("without a sandbox");
});

test("keeps the last Codex request locally across restart without adding activity", async () => {
  const root = mkdtempSync(join(tmpdir(), "resume-test-"));
  roots.push(root);
  const file = join(root, "app.db");
  const f = setup(file);
  const task = f.queue();
  f.dispatcher.tick();
  const agent = f.started[0]!;
  agent.event({ kind: "run.session", message: "Started", sessionId: "thread" });
  agent.event({
    kind: "session.cache",
    message: "",
    cache: { model: null, reads: 0, writes: null, lifetimeMs: null, contextTokens: 120 },
  });
  await complete(f, 0);
  const reopened = openDatabase(file);
  databases.push(reopened);
  expect(savedCache(reopened, task.id, f.deviceId, "codex", "thread")).toMatchObject({
    contextTokens: 120,
    cachedTokens: 0,
    expiresAt: null,
  });
  expect(savedCache(reopened, task.id, f.deviceId, "codex", "other")).toBeUndefined();
  expect(
    reopened.prepare("SELECT id FROM events WHERE kind='session.cache'").get(),
  ).toBeUndefined();
});
test("Claude hits refresh the same model's lifetime until compaction", () => {
  const f = setup();
  const run = {
    taskId: f.draft().id,
    deviceId: f.deviceId,
    id: uuidv7(),
    sessionId: "session",
    provider: "claude" as const,
  };
  const read = () => savedCache(f.db, run.taskId, f.deviceId, "claude", "session");
  const hit = { model: "opus", reads: 12, writes: 0, lifetimeMs: null, contextTokens: 14 };
  saveCache(f.db, run, { ...hit, writes: 2, lifetimeMs: 300000 }, 1);
  saveCache(f.db, run, hit, 500);
  expect(read()).toEqual({ contextTokens: 14, recacheTokens: 12, expiresAt: 300500 });
  saveCache(f.db, run, { ...hit, model: "sonnet" }, 600);
  expect(read()?.expiresAt).toBeNull();
  saveCache(f.db, run, null, 700);
  expect(read()).toBeNull();
});
