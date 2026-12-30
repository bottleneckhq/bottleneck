import { uuidv7, type AgentProvider } from "#schema";
import { afterEach, expect, test, vi } from "vitest";

import type { SideChatRequest } from "../../shared/side-chats.js";
import type { AgentAdapter, SessionEvent, SessionRequest, SessionResult } from "../agents/types.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createSettingsService } from "../services/settings.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createTasksService } from "../services/tasks.js";
import { createSideChats } from "./side-chats.js";
import { createExecutionStore } from "./store.js";
import { pendingReplies } from "./task-turn.js";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
const settled = () => new Promise((resolve) => setImmediate(resolve));
const ok = (message: string): SessionResult => ({ ok: true, cancelled: false, message });
const failed = (message: string): SessionResult => ({ ok: false, cancelled: false, message });
const fallback = { provider: "claude", model: null, effortLevel: null } as const;

function setup(provider: AgentProvider = "claude") {
  const db = openDatabase(":memory:");
  databases.push(db);
  migrate(db, migrations);
  const deviceId = uuidv7();
  const started: {
    request: SessionRequest;
    event: (event: SessionEvent) => void;
    finish: (result: SessionResult) => void;
    cancel: () => void;
  }[] = [];
  const adapter: AgentAdapter = {
    start(request, event) {
      let finish!: (result: SessionResult) => void;
      const done = new Promise<SessionResult>((resolve) => (finish = resolve));
      const cancel = vi.fn(() => finish({ ok: false, cancelled: true, message: "Stopped" }));
      started.push({ request, event, finish, cancel });
      return { done, cancel };
    },
  };
  const tasks = createTasksService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, createSettingsService(db, deviceId));
  const forkPoint = vi.fn(async (): Promise<string | null> => "cut");
  const create = () =>
    createSideChats({
      db,
      deviceId,
      store,
      adapters: { claude: adapter, codex: adapter, grok: adapter, opencode: adapter },
      folders: () => ({ folder: "/fixture/worktree" }),
      forkPoint,
    });
  const side = create();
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
    { projectId, deviceId, repoPath: "/fixture/repo", extraDirectoryPaths: ["/x"], updatedAt: 1 },
  );
  const task = tasks.create({
    projectId,
    title: "Store data",
    body: "Pick a database",
    provider,
  });
  tasks.update({ id: task.id, status: "queued" });
  const events = createEventsRepository(db);
  const kinds = () => events.list({ taskId: task.id, limit: 1000 }).map(({ kind }) => kind);
  return {
    db,
    store,
    tasks,
    task,
    started,
    forkPoint,
    kinds,
    side,
    create,
    replies: createTaskRepliesService(db, deviceId, tasks),
    /** Starts the task's turn, and finishes it when given a response. */
    turn(response?: string) {
      const { run } = store.start(tasks.get(task.id));
      store.event(run.id, { kind: "run.session", message: "", sessionId: "original" });
      if (response) store.finish(run.id, ok(response));
      return events.list({ taskId: task.id, order: "desc", limit: 1 })[0]!;
    },
    async ask(question: string, more: Partial<Extract<SideChatRequest, { action: "ask" }>> = {}) {
      const chats = side.handle({ action: "ask", taskId: task.id, question, fallback, ...more });
      await settled();
      return chats;
    },
    list: () => side.handle({ action: "list", taskId: task.id }),
  };
}

test("copies a running turn's session, without touching the task or its next prompt", async () => {
  const f = setup();
  f.turn();
  const before = f.tasks.get(f.task.id);
  const [chat] = await f.ask("Why SQLite?");
  expect(chat!.exchanges).toMatchObject([{ state: "answering", question: "Why SQLite?" }]);
  const { request, event, finish } = f.started[0]!;
  expect(request).toMatchObject({
    cwd: "/fixture/worktree",
    extraDirectories: ["/x"],
    sandbox: "read-only",
    aside: true,
    copySession: true,
    resumeSessionId: "original",
  });
  expect(request.prompt).toContain("<question>\nWhy SQLite?\n</question>");
  expect(f.forkPoint).not.toHaveBeenCalled();
  event({ kind: "run.session", message: "", sessionId: "side" });
  event({ kind: "agent.command_started", message: "Read: /fixture/db.ts" });
  expect(f.list()[0]!.exchanges[0]).toMatchObject({ message: "Read: /fixture/db.ts" });
  finish(ok("It is built in."));
  await settled();
  expect(f.list()).toMatchObject([
    { recentOnly: false, exchanges: [{ state: "answered", message: "It is built in." }] },
  ]);
  expect(f.tasks.get(f.task.id)).toEqual(before);
  expect(f.store.active()).toHaveLength(1);
  expect(pendingReplies(f.db, f.task.id)).toEqual([]);
  expect(f.side.sessions()).toEqual([{ taskId: f.task.id, provider: "claude", sessionId: "side" }]);
});

test("ends the copy at the response asked about, and follow-ups continue the chat's session", async () => {
  const f = setup("codex");
  const response = f.turn("Use SQLite.");
  await f.ask("Why?", { responseId: response.id, quote: "SQLite" });
  expect(f.forkPoint).toHaveBeenCalledWith("codex", "original", response.createdAt);
  const first = f.started[0]!;
  expect(first.request).toMatchObject({ resumeSessionId: "original", forkAt: "cut" });
  expect(first.request).not.toHaveProperty("copySession");
  expect(first.request.prompt).toContain("<selected_text>\nSQLite\n</selected_text>");
  first.event({ kind: "run.session", message: "", sessionId: "side" });
  const chatId = f.list()[0]!.id;
  await expect(f.ask("And?", { chatId })).rejects.toThrow("Wait for the current answer");
  first.finish(ok("Built in."));
  await settled();
  await f.ask("Since when?", { chatId });
  expect(f.started[1]!.request).toMatchObject({ resumeSessionId: "side" });
  expect(f.started[1]!.request).not.toHaveProperty("forkAt");
  f.started[1]!.finish(ok("Node 22."));
  await settled();
  expect(f.list()).toMatchObject([
    { id: chatId, responseId: response.id, exchanges: [{ quote: "SQLite" }, { quote: null }] },
  ]);
});

test("uses recent messages when the session can't be copied", async () => {
  const f = setup();
  f.turn("Use SQLite.");
  await f.ask("Why?");
  f.started[0]!.finish(failed("No conversation found"));
  await settled();
  const { request, finish } = f.started[1]!;
  expect(request).not.toHaveProperty("resumeSessionId");
  expect(request.prompt).toContain("Pick a database");
  expect(request.prompt).toContain("Claude: Use SQLite.");
  finish(failed("Not logged in"));
  await settled();
  expect(f.list()).toMatchObject([
    { recentOnly: true, exchanges: [{ state: "failed", message: "Not logged in" }] },
  ]);
});

test("another agent answers for OpenCode, and nobody answers for Antigravity", async () => {
  const f = setup("claude");
  f.turn("Done.");
  const provide = (provider: string) =>
    f.db.prepare("UPDATE runs SET provider = ? WHERE task_id = ?").run(provider, f.task.id);
  provide("opencode");
  const [chat] = await f.ask("Why?");
  expect(chat!.provider).toBe("claude");
  expect(f.started[0]!.request).not.toHaveProperty("resumeSessionId");
  provide("antigravity");
  await expect(f.ask("Why?")).rejects.toThrow("Antigravity");
});

test("stops an answer, and closing the app leaves no question waiting", async () => {
  const f = setup();
  f.turn("Done.");
  const [chat] = await f.ask("Why?");
  f.side.handle({ action: "stop", taskId: f.task.id, chatId: chat!.id });
  await settled();
  expect(f.list()[0]!.exchanges).toMatchObject([{ state: "stopped" }]);
  await f.ask("Still there?");
  // A crash records nothing, so a new process shows the question as failed.
  const restarted = f.create().handle({ action: "list", taskId: f.task.id });
  expect(restarted[1]!.exchanges).toMatchObject([{ state: "failed" }]);
  await f.side.stop();
  expect(f.list()[1]!.exchanges).toMatchObject([{ state: "stopped" }]);
  await expect(f.ask("Too late?")).rejects.toThrow("closing");
});

test("later turns and other agents never get side questions", async () => {
  const f = setup();
  f.turn("Use SQLite.");
  await f.ask("A secret question?");
  f.started[0]!.finish(ok("A secret answer."));
  await settled();
  f.replies.submit({ id: f.task.id, message: "Go on" });
  const { request } = f.store.start(f.tasks.get(f.task.id));
  expect(request).toMatchObject({ resumeSessionId: "original" });
  expect(request.prompt).toBe("Go on");
  expect(f.kinds()).toContain("side.answer");
});
