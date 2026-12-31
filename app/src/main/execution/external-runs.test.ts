import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuidv7, type Run } from "#schema";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { SessionRequest } from "../agents/types.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createEventsRepository } from "../repositories/events.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createRunsRepository } from "../repositories/runs.js";
import { createSettingsService } from "../services/settings.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createTasksService } from "../services/tasks.js";
import { createDispatcher } from "./dispatcher.js";
import { createExecutionStore, type ExecutionStore } from "./store.js";

const databases: Database[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function open(path = ":memory:") {
  const db = openDatabase(path);
  databases.push(db);
  migrate(db, migrations);
  const deviceId = getOrCreateDeviceId(db);
  const tasks = createTasksService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, createSettingsService(db, deviceId));
  return { db, deviceId, tasks, store, replies: createTaskRepliesService(db, deviceId, tasks) };
}

/** A task whose session is open in the user's terminal. */
function external(
  status: "running" | "exited" = "running",
  continuation = false,
  agent: Pick<Run, "provider" | "model"> = { provider: "claude", model: "cli-default" },
) {
  const app = open();
  const { db, deviceId, tasks } = app;
  const at = Date.now();
  const record = { createdAt: at, updatedAt: at, deletedAt: null, deviceId };
  const projectId = uuidv7();
  createProjectsRepository(db).insert(
    { id: projectId, name: "Repo", defaultBranch: null, ...record },
    { projectId, deviceId, repoPath: "/repo", extraDirectoryPaths: [], updatedAt: at },
  );
  const task = tasks.create({ projectId, title: "Outside", body: "", provider: agent.provider });
  const run: Run = {
    id: uuidv7(),
    taskId: task.id,
    ...agent,
    effort: { level: null, maxTurns: null, maxCostUsd: null, maxTokens: null },
    sessionId: "session",
    costUsd: null,
    tokens: null,
    timing: { startedAt: at, finishedAt: status === "exited" ? at : null },
    status,
    exitReason: status === "exited" ? "completed" : null,
    origin: "external",
    ...record,
  };
  createRunsRepository(db).save(run);
  addEvent(db, run, "run.started", "Started in a terminal", run.id, {
    continuation,
    prompt: "Outside",
    agentAssigned: true,
  });
  if (status === "exited") addEvent(db, run, "run.exited", "Done.", run.id);
  tasks.update({ id: task.id, status: status === "running" ? "working" : "pending_approval" });
  return { ...app, projectId, task, run };
}

function addEvent(
  db: Database,
  run: Run,
  kind: string,
  message: string,
  runId: string | null,
  data = {},
) {
  const at = Date.now();
  createEventsRepository(db).insert({
    id: uuidv7(),
    taskId: run.taskId,
    runId,
    kind,
    message,
    data,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
    deviceId: run.deviceId,
  });
}

/** What the CLI's hook does when a turn finishes. */
function endTurn(db: Database, tasks: ReturnType<typeof open>["tasks"], run: Run) {
  const timing = { ...run.timing, finishedAt: Date.now() };
  createRunsRepository(db).save({ ...run, status: "exited", exitReason: "completed", timing });
  addEvent(db, run, "run.exited", "Done.", run.id);
  tasks.update({ id: run.taskId, status: "pending_approval" });
}

function dispatch(store: ExecutionStore) {
  const starts: SessionRequest[] = [];
  const cancel = vi.fn();
  const start = (request: SessionRequest) => {
    starts.push(request);
    return { cancel, done: new Promise<never>(() => {}) };
  };
  return { starts, cancel, dispatcher: createDispatcher(store, { start }, vi.fn()) };
}

describe("a session outside the app", () => {
  test("keeps its origin when saved", () => {
    const { db, run } = external();
    expect(createRunsRepository(db).get(run.id)?.origin).toBe("external");
  });

  test("survives a restart and uses none of the app's slots", () => {
    const { store, tasks, task, run } = external();
    const dispatcher = createDispatcher(store, { start: vi.fn() }, vi.fn());
    dispatcher.start();
    dispatcher.tick();
    expect(tasks.get(task.id).status).toBe("working");
    expect(store.runs.get(run.id)?.status).toBe("running");
    expect(store.active()).toEqual([]);
    expect(dispatcher.isIdle()).toBe(true);
  });

  test("needs attention once its recorded process is gone", () => {
    const { store, tasks, task, run } = external();
    const { pid } = spawnSync(process.execPath, ["-e", "0"]);
    store.rememberProcess(run.id, pid);
    store.reapOrphans(new Set());
    expect(store.runs.get(run.id)?.exitReason).toBe("crashed");
    expect(tasks.get(task.id).status).toBe("needs_input");
  });

  test("continues here from a reply once its turn has ended", () => {
    const { store, replies, task } = external("exited");
    const { starts, dispatcher } = dispatch(store);
    replies.submit({ id: task.id, message: "More" });
    dispatcher.tick();
    expect(starts).toMatchObject([{ prompt: "More", resumeSessionId: "session", cwd: "/repo" }]);
    expect(store.runs.list({ taskId: task.id }).at(-1)).toMatchObject({ status: "running" });
  });

  test("restores the model for an older imported Codex task", () => {
    const { db, deviceId, task } = external("exited", false, {
      provider: "codex",
      model: "terminal-model",
    });
    const settings = createSettingsService(db, deviceId);
    settings.update({
      scope: "app",
      projectId: null,
      key: "agent.defaults",
      value: { provider: "codex", model: "desktop-model" },
    });
    const tasks = createTasksService(db, deviceId);
    const store = createExecutionStore(db, deviceId, tasks, settings);
    const replies = createTaskRepliesService(db, deviceId, tasks);
    expect(tasks.get(task.id).model).toBe("terminal-model");
    const { starts, dispatcher } = dispatch(store);
    replies.submit({ id: task.id, message: "More" });
    dispatcher.tick();
    expect(starts).toMatchObject([
      { prompt: "More", model: "terminal-model", resumeSessionId: "session" },
    ]);
    expect(createEventsRepository(db).list({ taskId: task.id })).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "agent.switched" })]),
    );
  });

  test("preserves a later explicit change to the CLI default", () => {
    const { db, deviceId, task, tasks } = external("exited", false, {
      provider: "codex",
      model: "terminal-model",
    });
    tasks.update({ id: task.id, model: "another-model" });
    tasks.update({ id: task.id, model: null });
    expect(createTasksService(db, deviceId).get(task.id).model).toBeNull();
  });

  test("holds a reply until the terminal's turn ends, then sends it once", () => {
    const { db, store, tasks, replies, task, run } = external();
    const { starts, dispatcher } = dispatch(store);
    replies.submit({ id: task.id, message: "And the tests" });
    // Typed in the terminal during the turn, so the agent already has it.
    addEvent(db, run, "user.message", "Typed there", run.id);
    dispatcher.tick();
    expect(starts).toEqual([]);
    expect(tasks.get(task.id).status).toBe("working");
    endTurn(db, tasks, run);
    dispatcher.tick();
    expect(starts).toMatchObject([{ prompt: "And the tests", resumeSessionId: "session" }]);
  });

  test("doesn't send a held reply again after the user stops it", () => {
    const { db, store, tasks, replies, task, run } = external();
    replies.submit({ id: task.id, message: "And the tests" });
    endTurn(db, tasks, run);
    store.queueWaitingReplies();
    expect(tasks.get(task.id).status).toBe("queued");
    tasks.update({ id: task.id, status: "needs_input", needsInputReason: "question" });
    store.queueWaitingReplies();
    expect(tasks.get(task.id).status).toBe("needs_input");
  });

  test.each([false, true])("takes over a turn waiting on the user (continuation: %s)", (again) => {
    const { db, store, tasks, replies, task, run } = external("running", again);
    const { starts, dispatcher } = dispatch(store);
    createRunsRepository(db).save({ ...run, status: "needs_input" });
    tasks.update({ id: task.id, status: "needs_input", needsInputReason: "question" });
    replies.submit({ id: task.id, message: "Blue" });
    expect(store.runs.get(run.id)).toMatchObject({ status: "exited", exitReason: "cancelled" });
    dispatcher.tick();
    // The terminal's own prompt already reached the session.
    expect(starts).toMatchObject([{ prompt: "Blue", resumeSessionId: "session" }]);
  });

  test("can't be queued without a reply while its turn is running", () => {
    const { tasks, task } = external();
    expect(() => tasks.update({ id: task.id, status: "queued" })).toThrow(/Send a reply/);
  });

  test("stops the app's agent when the user continues in a terminal", () => {
    const { store, tasks, replies, task } = external("exited");
    const { dispatcher, cancel } = dispatch(store);
    replies.submit({ id: task.id, message: "More" });
    dispatcher.tick();
    const own = store.runs.list({ taskId: task.id }).at(-1)!;
    dispatcher.tick();
    expect(cancel).not.toHaveBeenCalled();
    // What the CLI's prompt hook does. The task stays Working, now for the terminal's run.
    const timing = { ...own.timing, finishedAt: Date.now() };
    store.runs.save({ ...own, status: "exited", exitReason: "cancelled", timing });
    dispatcher.tick();
    expect(cancel).toHaveBeenCalledOnce();
    expect(tasks.get(task.id).status).toBe("working");
  });

  test("can still be marked done", () => {
    const { tasks, task } = external("exited");
    expect(tasks.update({ id: task.id, status: "done" }).status).toBe("done");
  });
});

/** The CLI's folder, `../cli`. The app doesn't need it to build or test. */
const cli = process.env["BOTTLENECK_CLI_REPO"];

function buildCLI() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bottleneck-cli-")));
  roots.push(root);
  const binary = join(root, "bottleneck");
  execFileSync("go", ["build", "-o", binary, "."], { cwd: cli! });
  return { root, binary };
}

/** Runs the real CLI against a database this app then reads with its own schemas. */
test.skipIf(!cli)("reads what the CLI writes", { timeout: 60_000 }, () => {
  const { root, binary } = buildCLI();
  const repo = join(root, "my-repo");
  execFileSync("git", ["init", "-q", repo]);
  const env: NodeJS.ProcessEnv = { ...process.env, BOTTLENECK_USER_DATA: root };
  delete env["BOTTLENECK_HOOKS"];
  delete env["CLAUDE_CODE_ENTRYPOINT"];
  const hook = (name: string, fields: object = {}) =>
    execFileSync(binary, ["hook", "codex"], {
      env: { ...env, BOTTLENECK_ALLOW_NESTED: "1" },
      input: JSON.stringify({ hook_event_name: name, session_id: "s1", cwd: repo, ...fields }),
    });

  // The CLI creates the database, then the app opens it.
  hook("UserPromptSubmit", {
    prompt: "Fix the login bug\n\nIt fails on Safari.",
    turn_id: "t1",
    model: "terminal-model",
  });
  const { db, deviceId, tasks, store, replies } = open(join(root, "bottleneck.db"));
  const [task] = tasks.list();
  expect(task).toMatchObject({
    title: "Fix the login bug",
    status: "working",
    provider: "codex",
    model: "terminal-model",
  });
  expect(task?.deviceId).toBe(deviceId);
  expect(createProjectsRepository(db).get(task!.projectId)?.name).toBe("my-repo");
  expect(store.runs.list({ activeOnly: true })).toMatchObject([
    { origin: "external", sessionId: "s1", status: "running" },
  ]);

  // Both have it open now.
  hook("Stop", { last_assistant_message: "Which browser first?", turn_id: "t1" });
  expect(tasks.get(task!.id)).toMatchObject({
    status: "needs_input",
    needsInputReason: "question",
  });
  tasks.update({ id: task!.id, status: "done" });
  hook("UserPromptSubmit", { prompt: "Safari", turn_id: "t2", model: "other-terminal-model" });
  expect(tasks.get(task!.id)).toMatchObject({ status: "working", model: "other-terminal-model" });
  const events = createEventsRepository(db).list({ taskId: task!.id });
  expect(events.map((event) => event.id)).toEqual(events.map((event) => event.id).sort());
  expect(events.find((event) => event.kind === "run.exited")?.message).toBe("Which browser first?");
  expect(db.prepare("SELECT COUNT(*) AS n FROM change_log WHERE entity = 'run'").get()?.["n"]).toBe(
    3,
  );

  // A reply sent from the app mid-turn goes out when the terminal finishes.
  const { starts, cancel, dispatcher } = dispatch(store);
  replies.submit({ id: task!.id, message: "And Firefox" });
  hook("Stop", { last_assistant_message: "Fixed.", turn_id: "t2" });
  dispatcher.tick();
  expect(starts).toMatchObject([
    { prompt: "And Firefox", model: "other-terminal-model", resumeSessionId: "s1" },
  ]);
  // The terminal can take the task back, which stops the app's agent.
  hook("UserPromptSubmit", { prompt: "Actually, Chrome", turn_id: "t3" });
  dispatcher.tick();
  expect(cancel).toHaveBeenCalledOnce();
  expect(tasks.get(task!.id).status).toBe("working");
  expect(store.runs.list({ activeOnly: true })).toMatchObject([
    { origin: "external", sessionId: "s1" },
  ]);
});

test.skipIf(!cli)(
  "dispatches tasks started and replied to through the CLI",
  { timeout: 60_000 },
  () => {
    const { root, binary } = buildCLI();
    const call = (...args: string[]) =>
      execFileSync(binary, args, {
        encoding: "utf8",
        env: { ...process.env, BOTTLENECK_USER_DATA: root },
      });
    const { db, deviceId, tasks, store } = open(join(root, "bottleneck.db"));
    const timestamp = Date.now();
    const projectId = uuidv7();
    createProjectsRepository(db).insert(
      {
        id: projectId,
        name: "Repo",
        defaultBranch: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        deletedAt: null,
        deviceId,
      },
      { projectId, deviceId, repoPath: root, extraDirectoryPaths: [], updatedAt: timestamp },
    );
    const settings = createSettingsService(db, deviceId);
    settings.update({
      scope: "project",
      projectId,
      key: "agent.defaults",
      value: { provider: "codex", model: "project-model", effortLevel: "low" },
    });
    call("add", "--project", projectId, "First draft");
    const [task] = tasks.list();
    const id = task!.id;
    call("edit", id, "--title", "Fix sign-in", "--prompt", "Check Safari first.");
    call("start", id);
    expect(tasks.get(id)).toMatchObject({
      title: "Fix sign-in",
      body: "Check Safari first.",
      status: "queued",
      provider: "codex",
      model: "project-model",
      effortLevel: "low",
    });
    settings.update({
      scope: "project",
      projectId,
      key: "agent.defaults",
      value: { provider: "claude", model: "later-model" },
    });
    const { starts, dispatcher } = dispatch(store);
    dispatcher.tick();
    expect(starts).toMatchObject([{ prompt: "Check Safari first.", model: "project-model" }]);
    expect(tasks.get(id).status).toBe("working");
    const [first] = store.runs.list({ taskId: id, activeOnly: true });
    store.event(first!.id, { kind: "agent.message", message: "Safari passed.", sessionId: "s1" });
    store.finish(first!.id, { ok: true, cancelled: false, message: "Safari passed." });

    call("edit", id, "--permission-mode", "plan");
    expect(
      settings.get({ scope: "project", projectId, key: `tasks.${id}.permissionMode` })?.value,
    ).toEqual({ provider: "codex", mode: "plan" });
    call("reply", id, "Check Firefox too.");
    dispatcher.tick();
    expect(starts).toMatchObject([
      { prompt: "Check Safari first." },
      { prompt: "Check Firefox too.", resumeSessionId: "s1" },
    ]);
    const [second] = store.runs.list({ taskId: id, activeOnly: true });
    store.finish(second!.id, { ok: true, cancelled: false, message: "Firefox passed." });
    call("done", id);
    expect(tasks.get(id)).toMatchObject({ status: "done", body: "Check Safari first." });
    expect(createEventsRepository(db).list({ taskId: id })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "task.updated", data: { fields: ["title", "body"] } }),
        expect.objectContaining({
          kind: "user.message",
          message: "Check Firefox too.",
          runId: null,
        }),
      ]),
    );
  },
);
