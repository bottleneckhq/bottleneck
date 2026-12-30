import { uuidv7, type AgentProvider, type Task } from "#schema";
import { afterEach, expect, test, vi } from "vitest";

import type { AgentAdapter, SessionEvent, SessionRequest, SessionResult } from "../agents/types.js";
import { permissionModeKey } from "../../shared/execution.js";
import { openCodeMode } from "../../shared/permission-modes.js";
import { formatTaskReference } from "../../shared/task-references.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createSettingsService } from "../services/settings.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createTasksService } from "../services/tasks.js";
import { createDispatcher } from "./dispatcher.js";
import { continuePrompt } from "./handoff.js";
import { forkNote } from "./fork.js";
import { createExecutionStore } from "./store.js";
import type { SessionFork } from "./task-turn.js";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const settled = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const db = openDatabase(":memory:");
  databases.push(db);
  migrate(db, migrations);
  const deviceId = uuidv7();
  const started: {
    request: SessionRequest;
    event: (event: SessionEvent) => void;
    finish: (result: SessionResult) => void;
  }[] = [];
  const adapter: AgentAdapter = {
    start(request, event) {
      let finish!: (result: SessionResult) => void;
      const done = new Promise<SessionResult>((resolve) => (finish = resolve));
      started.push({ request, event, finish });
      return { done, cancel: vi.fn() };
    },
  };
  const tasks = createTasksService(db, deviceId);
  const settings = createSettingsService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, settings);
  const replies = createTaskRepliesService(db, deviceId, tasks);
  const forkPoint = vi.fn(async (_: SessionFork): Promise<string | null> => "cut");
  const report = vi.fn();
  const dispatcher = createDispatcher(
    store,
    adapter,
    report,
    undefined,
    undefined,
    undefined,
    forkPoint,
  );
  const projectId = uuidv7();
  createProjectsRepository(db).insert(
    {
      id: projectId,
      name: "Repo",
      defaultBranch: null,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
      deviceId,
    },
    { projectId, deviceId, repoPath: "/fixture/repo", extraDirectoryPaths: [], updatedAt: 1 },
  );
  const events = (task: Task, kind: string) =>
    createEventsRepository(db)
      .list({ taskId: task.id })
      .filter((event) => event.kind === kind);
  const f = {
    db,
    tasks,
    settings,
    store,
    replies,
    forkPoint,
    report,
    events,
    /** Starts the queued turn, and returns what its agent was sent. */
    async start(sessionId?: string) {
      const count = started.length;
      dispatcher.tick();
      await settled();
      expect(started).toHaveLength(count + 1);
      const { request, event } = started.at(-1)!;
      if (sessionId) event({ kind: "run.session", message: "Started", sessionId });
      return request;
    },
    async finish(message = "Done", ok = true) {
      const { event, finish } = started.at(-1)!;
      if (ok) event({ kind: "agent.message", message });
      finish({ ok, cancelled: false, message });
      await settled();
    },
    /** A task with two answered turns. */
    async source(provider: AgentProvider = "claude") {
      const task = tasks.create({ projectId, title: "Search", body: "Add a search box." });
      tasks.update({ id: task.id, provider, status: "queued" });
      await f.start("original");
      await f.finish("Added the box");
      replies.submit({ id: task.id, message: "Now make it fuzzy" });
      await f.start();
      await f.finish("Made it fuzzy");
      const [last, first] = events(task, "run.exited").sort((a, b) => (a.id < b.id ? 1 : -1));
      return { task, first: first!, last: last! };
    },
    fork(from: Task, eventId: string, body: string, provider: AgentProvider = "claude") {
      const fork = tasks.create({
        projectId,
        title: "Fork",
        body,
        provider,
        forkedFrom: { taskId: from.id, eventId },
      });
      tasks.update({ id: fork.id, status: "queued" });
      return fork;
    },
    sessionId: (task: Task) => store.runs.list({ taskId: task.id }).at(-1)!.sessionId,
  };
  return f;
}

test("a fork copies the session up to its response, then continues its own", async () => {
  const f = setup();
  const { task, first } = await f.source();
  const fork = f.fork(task, first.id, "Try a dropdown instead");
  expect(f.tasks.get(fork.id).forkedFrom).toEqual({ taskId: task.id, eventId: first.id });
  const request = await f.start();
  expect(f.forkPoint).toHaveBeenCalledExactlyOnceWith({
    provider: "claude",
    sessionId: "original",
    at: first.createdAt,
  });
  expect(request).toMatchObject({ resumeSessionId: "original", forkAt: "cut" });
  expect(request.prompt).toMatch(/^Try a dropdown instead\n\nThis conversation was forked/);
  expect(request.prompt).toContain("/fixture/repo");
  // The session already has these.
  expect(request.prompt).not.toContain("Add a search box.");
  // Until the copy reports its own ID, nothing may continue the original.
  expect(f.sessionId(fork)).toBeNull();
  expect(f.events(fork, "agent.forked")).toMatchObject([
    { message: `Forked from ${formatTaskReference(task.id)} · Kept everything` },
  ]);
  await f.finish("Used a dropdown", false);

  // A copy that never started is made again.
  f.tasks.update({ id: fork.id, status: "queued" });
  expect(await f.start("copy")).toMatchObject({ resumeSessionId: "original", forkAt: "cut" });
  expect(f.sessionId(fork)).toBe("copy");
  await f.finish("Used a dropdown");
  f.replies.submit({ id: fork.id, message: "Add tests" });
  const next = await f.start();
  expect(next).toMatchObject({ prompt: "Add tests", resumeSessionId: "copy" });
  expect(next.forkAt).toBeUndefined();
  await f.finish();

  f.replies.submit({ id: task.id, message: "Thanks" });
  expect(await f.start()).toMatchObject({ prompt: "Thanks", resumeSessionId: "original" });
  await f.finish();
  expect(f.report).not.toHaveBeenCalled();
});

test("a slash command stays bare, and an empty message asks the copy to continue", async () => {
  const f = setup();
  const { task, last } = await f.source();
  f.fork(task, last.id, "/review");
  expect((await f.start("a")).prompt).toBe("/review");
  await f.finish();
  f.fork(task, last.id, "");
  expect((await f.start("b")).prompt.startsWith(continuePrompt)).toBe(true);
  await f.finish();
});

test("without a session to copy, a fork gets the messages up to its response", async () => {
  const f = setup();
  const { task, first } = await f.source();
  f.forkPoint.mockResolvedValue(null);
  const fork = f.fork(task, first.id, "Try a dropdown instead");
  const request = await f.start("own");
  expect(request.resumeSessionId).toBeUndefined();
  expect(request.forkAt).toBeUndefined();
  expect(request.prompt).toContain("Add a search box.");
  expect(request.prompt).toContain("Added the box");
  expect(request.prompt).toContain("Try a dropdown instead");
  expect(request.prompt).not.toContain("fuzzy");
  expect(f.events(fork, "agent.forked")[0]?.message).toMatch(/Recent messages$/);
  await f.finish("Used a dropdown");
  f.replies.submit({ id: fork.id, message: "Add tests" });
  expect(await f.start()).toMatchObject({ prompt: "Add tests", resumeSessionId: "own" });
  await f.finish();
});

test("a failure to read the session falls back to messages", async () => {
  const f = setup();
  const { task, first } = await f.source();
  f.forkPoint.mockRejectedValue(new Error("unreadable"));
  f.fork(task, first.id, "Go on");
  expect((await f.start()).prompt).toContain("Added the box");
  await f.finish();
  expect(f.report).toHaveBeenCalledOnce();
});

test("another agent gets the messages, unless it can't be sent them", async () => {
  const f = setup();
  const { task, first } = await f.source();
  f.fork(task, first.id, "Go on", "codex");
  const request = await f.start();
  expect(f.forkPoint).not.toHaveBeenCalled();
  expect(request.forkAt).toBeUndefined();
  expect(request.prompt).toContain("Added the box");
  await f.finish();
  const refused = f.fork(task, first.id, "Go on", "opencode");
  f.settings.update({
    scope: "project",
    projectId: refused.projectId,
    key: permissionModeKey(refused.id),
    value: { provider: "opencode", mode: openCodeMode },
  });
  const queued = f.tasks.get(refused.id);
  expect(() => f.store.start(queued)).toThrow(/can't continue a forked conversation/);
});

test("a fork of a fork copies the fork, or gets both conversations as text", async () => {
  const f = setup();
  const { task, first } = await f.source();
  const fork = f.fork(task, first.id, "Try a dropdown instead");
  await f.start("copy");
  await f.finish("Used a dropdown");
  const response = f.events(fork, "run.exited")[0]!;
  f.fork(fork, response.id, "Style it");
  expect(await f.start("second")).toMatchObject({ resumeSessionId: "copy", forkAt: "cut" });
  await f.finish();
  f.fork(fork, response.id, "Style it", "codex");
  const { prompt } = await f.start();
  for (const text of ["Add a search box.", "Added the box", "Used a dropdown", "Style it"])
    expect(prompt).toContain(text);
  expect(prompt).not.toContain("fuzzy");
  await f.finish();
});

test("only a completed response of that task can be forked", async () => {
  const f = setup();
  const { task, first } = await f.source();
  const other = await f.source("antigravity");
  const message = f.events(task, "agent.message")[0]!;
  expect(() => f.fork(task, message.id, "")).toThrow(/completed response/);
  expect(() => f.fork(other.task, first.id, "")).toThrow(/completed response/);
  expect(() => f.fork(other.task, other.first.id, "")).toThrow(/Antigravity/);
  f.replies.submit({ id: task.id, message: "Break" });
  await f.start();
  await f.finish("Crashed", false);
  const crashed = f.events(task, "run.exited").sort((a, b) => (a.id < b.id ? 1 : -1))[0]!;
  expect(() => f.fork(task, crashed.id, "")).toThrow(/completed response/);
});

test("a copy is told what differs from the original conversation", async () => {
  const f = setup();
  const { task, first } = await f.source();
  const fork = f.fork(task, first.id, "Go on");
  expect(forkNote(f.db, fork.id, "/new", false)).not.toMatch(/already there|not Bot/);
  expect(forkNote(f.db, fork.id, "/new", true)).toContain("not Bot");
  createEventsRepository(f.db).insert({
    ...first,
    id: uuidv7(),
    taskId: fork.id,
    runId: null,
    kind: "workspace.committed",
  });
  expect(forkNote(f.db, fork.id, "/new", false)).toContain("already there");
});
