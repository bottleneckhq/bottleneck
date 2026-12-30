import { uuidv7, type AgentProvider, type Task } from "#schema";
import type { SwitchContext } from "#api";
import { afterEach, expect, test, vi } from "vitest";

import type { AgentAdapter, SessionEvent, SessionRequest, SessionResult } from "../agents/types.js";
import { executionLimitsKey, permissionModeKey } from "../../shared/execution.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createSettingsService } from "../services/settings.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createTasksService } from "../services/tasks.js";
import { createDispatcher } from "./dispatcher.js";
import { continuePrompt, summaryPrompt } from "./handoff.js";
import { createExecutionPermissions } from "./permissions.js";
import { savedCache } from "./resume-cache.js";
import { createExecutionStore } from "./store.js";

const databases: Database[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const db of databases.splice(0)) db.close();
});

interface Started {
  request: SessionRequest;
  event: (event: SessionEvent) => void;
  finish: (result: SessionResult) => void;
  cancel: ReturnType<typeof vi.fn>;
}

const original = "Add a search box.";

function setup() {
  const db = openDatabase(":memory:");
  databases.push(db);
  migrate(db, migrations);
  const deviceId = uuidv7();
  const started: Started[] = [];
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
  const report = vi.fn();
  /** The app's services over this database, as after a restart. */
  function open() {
    const tasks = createTasksService(db, deviceId);
    const settings = createSettingsService(db, deviceId);
    const store = createExecutionStore(db, deviceId, tasks, settings);
    const permissions = createExecutionPermissions(db, tasks, settings, store);
    const dispatcher = createDispatcher(store, adapter, report, permissions);
    const replies = createTaskRepliesService(db, deviceId, tasks);
    return { tasks, settings, store, permissions, dispatcher, replies };
  }
  let app = open();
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
  const f = {
    db,
    started,
    report,
    deviceId,
    get app() {
      return app;
    },
    restart() {
      app = open();
    },
    create(provider: AgentProvider = "claude", model: string | null = "claude-opus-5-6"): Task {
      const task = app.tasks.create({ projectId, title: "Search", body: original });
      return app.tasks.update({ id: task.id, provider, model, status: "queued" });
    },
    /** Starts the queued turn, and returns what its agent was sent. */
    start(sessionId?: string): SessionRequest {
      const count = started.length;
      app.dispatcher.tick();
      expect(started).toHaveLength(count + 1);
      const { request, event } = started.at(-1)!;
      if (sessionId) event({ kind: "run.session", message: "Started", sessionId });
      return request;
    },
    async finish(message = "Done", result: Partial<SessionResult> = {}) {
      const { event, finish } = started.at(-1)!;
      if (result.ok !== false) event({ kind: "agent.message", message });
      finish({ ok: true, cancelled: false, message, ...result });
      await settled();
    },
    async turn(sessionId: string, message?: string) {
      const request = f.start(sessionId);
      await f.finish(message);
      return request;
    },
    change(
      task: Task,
      provider: AgentProvider,
      model: string | null,
      context?: SwitchContext,
      interrupt?: boolean,
    ) {
      app.tasks.update({
        id: task.id,
        provider,
        model,
        ...(context ? { context } : {}),
        ...(interrupt ? { interrupt } : {}),
      });
    },
    reply: (task: Task, message: string) => app.replies.submit({ id: task.id, message }),
    events: (task: Task, kind: string) =>
      createEventsRepository(db)
        .list({ taskId: task.id })
        .filter((event) => event.kind === kind),
  };
  return f;
}

/** Lets a finished turn or summary reach the dispatcher. */
const settled = () => new Promise((resolve) => setImmediate(resolve));
const failed = { ok: false, cancelled: false } as const;
const opus = "claude-opus-5-6";
const sonnet = "claude-sonnet-5-6";
const gpt = "gpt-6.2-sol";

test("moving to another agent starts a session with the request, recent messages, and the reply", async () => {
  const f = setup();
  const task = f.create();
  f.start("claude-1");
  f.started[0]!.event({ kind: "agent.message", message: "Looking at the header first" });
  await f.finish("Added the box to the header");
  f.change(task, "codex", gpt, "new");
  f.reply(task, "Move it to the sidebar");
  const request = f.start("codex-1");
  expect(request).toMatchObject({ model: gpt });
  expect(request.resumeSessionId).toBeUndefined();
  expect(request.prompt).toContain("a task that Claude worked on");
  expect(request.prompt).toContain(`<original_request>\n${original}\n</original_request>`);
  expect(request.prompt).toContain("Claude: Added the box to the header");
  expect(request.prompt.endsWith("Move it to the sidebar")).toBe(true);
  // Progress notes from a finished turn, and a second copy of the reply, would only cost tokens.
  expect(request.prompt).not.toContain("Looking at the header first");
  expect(request.prompt.split("Move it to the sidebar")).toHaveLength(2);
  expect(request.prompt).not.toContain("--history");
  expect(f.events(task, "agent.switched")).toMatchObject([
    { message: "Switched from Claude Opus 5.6 to Codex gpt-6.2-sol · Recent messages" },
  ]);
  await f.finish("Moved");
  // The next turn is an ordinary one.
  f.reply(task, "Thanks, now add tests");
  expect(f.start()).toMatchObject({ prompt: "Thanks, now add tests", resumeSessionId: "codex-1" });
  expect(f.events(task, "agent.switched")).toHaveLength(1);
  await f.finish();
  expect(f.report).not.toHaveBeenCalled();
});

test("without a choice, a new model resumes the session and a new agent gets recent messages", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "claude", sonnet);
  f.reply(task, "Next");
  expect(f.start()).toMatchObject({ prompt: "Next", model: sonnet, resumeSessionId: "claude-1" });
  await f.finish();
  f.app.tasks.update({ id: task.id, provider: "codex" });
  // The old agent's model means nothing to the new one.
  expect(f.app.tasks.get(task.id)).toMatchObject({ provider: "codex", model: null });
  f.reply(task, "And then");
  const request = f.start();
  expect(request.resumeSessionId).toBeUndefined();
  expect(request.prompt).toContain("<earlier_messages>");
  await f.finish();
});

test("the same agent on a new model can start over with recent messages", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "claude", sonnet, "new");
  f.reply(task, "Next");
  const request = f.start("claude-2");
  expect(request.resumeSessionId).toBeUndefined();
  expect(request.prompt).toContain(original);
  await f.finish();
});

test("keeping everything resumes the session, with an instruction when there is no reply", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "claude", sonnet, "full");
  f.app.tasks.update({ id: task.id, status: "queued" });
  expect(f.start()).toMatchObject({ prompt: continuePrompt, resumeSessionId: "claude-1" });
  await f.finish();
  expect(f.events(task, "agent.switched")[0]?.message).toMatch(/Kept everything$/);
});

test("returning to an agent resumes its session with only the messages it missed", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1", "Claude's first answer");
  f.change(task, "codex", gpt, "new");
  f.reply(task, "Codex, fix the bug");
  await f.turn("codex-1", "Codex fixed the bug");
  f.change(task, "claude", opus, "full");
  f.reply(task, "Claude, write the docs");
  const request = f.start();
  expect(request.resumeSessionId).toBe("claude-1");
  expect(request.prompt).toContain("User: Codex, fix the bug");
  expect(request.prompt).toContain("Codex: Codex fixed the bug");
  expect(request.prompt).not.toContain("Claude's first answer");
  expect(request.prompt).not.toContain(original);
  expect(request.prompt.split("Claude, write the docs")).toHaveLength(2);
  expect(f.events(task, "agent.switched").at(-1)?.message).toMatch(/Continued its earlier session/);
  await f.finish();
});

test("returning to a model picks the session that last ran on it", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("opus-session");
  f.change(task, "claude", sonnet, "new");
  f.reply(task, "Two");
  await f.turn("sonnet-session", "Sonnet's answer");
  f.change(task, "claude", opus, "full");
  f.reply(task, "Three");
  const request = f.start();
  expect(request.resumeSessionId).toBe("opus-session");
  expect(request.prompt).toContain("Sonnet's answer");
  await f.finish();
});

test("an unfinished turn's message is sent again, with a warning about partial work", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1", "First answer");
  f.reply(task, "Add filters");
  f.start();
  f.started.at(-1)!.event({ kind: "agent.message", message: "Editing the filter list" });
  await f.finish("You've hit your usage limit", failed);
  f.change(task, "codex", gpt, "new");
  f.app.tasks.update({ id: task.id, status: "queued" });
  const { prompt } = f.start("codex-1");
  expect(prompt).toContain("Claude: Editing the filter list");
  expect(prompt).toContain("Claude's last turn stopped before it finished");
  expect(prompt.endsWith("Add filters")).toBe(true);
  expect(prompt.split("Add filters")).toHaveLength(2);
  await f.finish();
});

test("a first turn that did nothing leaves only the original request to send", async () => {
  const f = setup();
  const task = f.create();
  f.start();
  await f.finish("You've hit your usage limit", failed);
  f.change(task, "codex", gpt, "new");
  f.app.tasks.update({ id: task.id, status: "queued" });
  expect(f.start().prompt).toBe(original);
  await f.finish();
});

test("the choice survives a restart, and a failed launch sends the same handoff again", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1", "First answer");
  f.change(task, "claude", sonnet, "new");
  f.restart();
  f.reply(task, "Next");
  const first = f.start();
  expect(first.resumeSessionId).toBeUndefined();
  await f.finish("Not logged in", failed);
  f.app.tasks.update({ id: task.id, status: "queued" });
  const second = f.start("claude-2");
  expect(second.prompt).toBe(first.prompt);
  expect(second.resumeSessionId).toBeUndefined();
  await f.finish();
  expect(f.events(task, "agent.switched")).toHaveLength(1);
});

test("changing back before the next turn leaves the task as it was", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "codex", gpt, "new");
  f.change(task, "claude", opus, "summary");
  f.reply(task, "Next");
  expect(f.start()).toMatchObject({ prompt: "Next", resumeSessionId: "claude-1" });
  await f.finish();
  expect(f.events(task, "agent.switched")).toHaveLength(0);
});

test("long history is cut, with the command to read the rest", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1", "The oldest answer");
  for (let index = 0; index < 5; index++) {
    f.reply(task, `Request ${index}`);
    await f.turn("claude-1", `Answer ${index} ${"x".repeat(3_900)}`);
  }
  const reply = "y".repeat(20_000);
  f.change(task, "codex", gpt, "new");
  f.reply(task, reply);
  const { prompt } = f.start();
  expect(prompt).toContain(original);
  expect(prompt.endsWith(reply)).toBe(true);
  expect(prompt).toContain("Answer 4");
  expect(prompt).not.toContain("The oldest answer");
  expect(prompt).toContain(`bottleneck tasks ${task.id} --history`);
  expect(prompt.length).toBeLessThan(reply.length + 14_000);
  await f.finish();
});

test("a slash command stays first after a switch", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "codex", gpt, "new");
  f.reply(task, "/review");
  const { prompt } = f.start();
  expect(prompt.startsWith("/review\n\n")).toBe(true);
  expect(prompt).toContain(original);
  await f.finish();
});

test("Antigravity's replies are never sent to another agent", async () => {
  const f = setup();
  const task = f.create("antigravity", "gemini");
  await f.turn("agy-1", "A reply from Antigravity");
  f.change(task, "claude", opus, "summary");
  f.reply(task, "Continue here");
  const { prompt } = f.start();
  expect(prompt).not.toContain("A reply from Antigravity");
  expect(prompt).toContain(original);
  expect(f.events(task, "agent.handoff_started")).toHaveLength(0);
  await f.finish();
  expect(() => f.change(task, "antigravity", null, "full")).toThrow(/can only move to/);
});

test("Full Access doesn't follow a task to another agent", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.app.settings.update({
    scope: "project",
    projectId: task.projectId,
    key: permissionModeKey(task.id),
    value: { provider: "claude", mode: "bypassPermissions" },
  });
  expect(f.app.permissions.get(task.id).selectedMode).toBe("bypassPermissions");
  f.change(task, "codex", gpt, "new");
  const mode = f.app.permissions.get(task.id).selectedMode;
  expect(mode).not.toBe("danger-full-access");
  f.reply(task, "Next");
  expect(f.start().permissionMode).toBe(mode);
  await f.finish();
});

test("a summary comes from the old session on its own model, then opens the new one", async () => {
  const f = setup();
  const task = f.create();
  f.app.tasks.get(task.id);
  await f.turn("claude-1", "First answer");
  f.change(task, "codex", gpt, "summary");
  f.reply(task, "Next");
  const request = f.start();
  expect(request).toMatchObject({
    model: opus,
    prompt: summaryPrompt,
    resumeSessionId: "claude-1",
    sandbox: "read-only",
    noTools: true,
  });
  // It holds the project's slot, and isn't a run of the task.
  const waiting = f.create();
  f.app.dispatcher.tick();
  expect(f.started).toHaveLength(2);
  expect(f.app.tasks.get(task.id).status).toBe("queued");
  expect(f.app.dispatcher.isIdle()).toBe(false);
  f.started[1]!.event({
    kind: "cache",
    message: "",
    cache: { model: opus, contextTokens: 9_000, reads: 8_000, writes: 100, lifetimeMs: 3_600_000 },
  });
  f.started[1]!.finish({ ok: true, cancelled: false, message: "The box is in the header." });
  await settled();
  expect(savedCache(f.db, task.id, f.deviceId, "claude", "claude-1")).toMatchObject({
    contextTokens: 9_000,
  });
  const next = f.started[2]!.request;
  expect(next.prompt).toContain("<handoff_note>\nThe box is in the header.\n</handoff_note>");
  expect(next.prompt).toContain("Claude: First answer");
  expect(next.prompt.endsWith("Next")).toBe(true);
  expect(next).toMatchObject({ model: gpt });
  expect(f.events(task, "agent.switched")[0]?.message).toMatch(/Summary$/);
  await f.finish();
  expect(f.app.tasks.get(waiting.id).status).toBe("working");
  await f.finish();
});

test("a new summary replaces the one before it", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1", "Claude's answer");
  f.change(task, "codex", gpt, "summary");
  f.reply(task, "Codex, fix the bug");
  f.start();
  await f.finish("Claude's note");
  f.started.at(-1)!.event({ kind: "run.session", message: "Started", sessionId: "codex-1" });
  await f.finish("Codex fixed the bug");
  f.change(task, "grok", "grok-4.5", "summary");
  f.reply(task, "Grok, write the docs");
  f.start();
  await f.finish("Codex's note");
  const { prompt } = f.started.at(-1)!.request;
  expect(prompt).toContain("<handoff_note>\nCodex's note\n</handoff_note>");
  expect(prompt).toContain("User: Codex, fix the bug\n\nCodex: Codex fixed the bug");
  expect(prompt).not.toContain("Claude's note");
  expect(prompt).not.toContain("Claude's answer");
  expect(prompt).toContain("--history");
  await f.finish();
});

test("recent messages keep the reply an earlier summary was written after", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1", "Claude's answer");
  f.change(task, "codex", gpt, "summary");
  f.reply(task, "Codex, fix the bug");
  f.start();
  await f.finish("Claude's note");
  await f.finish("Codex fixed the bug");
  f.change(task, "grok", "grok-4.5", "new");
  f.reply(task, "Grok, write the docs");
  const { prompt } = f.start();
  expect(prompt).toContain(
    "<earlier_messages>\nUser: Codex, fix the bug\n\nSummary by an earlier agent: Claude's note\n\nCodex: Codex fixed the bug\n</earlier_messages>",
  );
  expect(prompt).toContain("--history");
  await f.finish();
});

test("a summary is written once, even when the app restarts before its turn", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "codex", gpt, "summary");
  f.app.store.recordSummary(f.app.store.runs.list({ taskId: task.id })[0]!, "Already written.");
  f.restart();
  f.reply(task, "Next");
  expect(f.start().prompt).toContain("Already written.");
  await f.finish();
});

test("a failed summary falls back to recent messages and says why", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1", "First answer");
  f.change(task, "codex", gpt, "summary");
  f.reply(task, "Next");
  f.start();
  f.started[1]!.finish({ ...failed, message: "Usage limit reached" });
  await settled();
  const { prompt } = f.started[2]!.request;
  expect(prompt).not.toContain("<handoff_note>");
  expect(prompt).toContain("Claude: First answer");
  expect(f.events(task, "agent.handoff_failed")[0]?.message).toContain("Usage limit reached");
  expect(f.events(task, "agent.switched")[0]?.message).toMatch(/Recent messages$/);
  await f.finish();
});

test("a summary that takes too long is stopped", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "codex", gpt, "summary");
  f.reply(task, "Next");
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  f.start();
  vi.advanceTimersByTime(120_000);
  expect(f.started[1]!.cancel).toHaveBeenCalledTimes(1);
  f.started[1]!.finish({ ok: false, cancelled: true, message: "Stopped" });
  await settled();
  expect(f.events(task, "agent.handoff_failed")[0]?.message).toContain("took too long");
  await f.finish();
});

test("stopping the task stops its summary, and queueing it again starts over", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "codex", gpt, "summary");
  f.reply(task, "Next");
  f.start();
  f.app.tasks.update({ id: task.id, status: "draft" });
  f.app.dispatcher.tick();
  expect(f.started[1]!.cancel).toHaveBeenCalledTimes(1);
  f.app.tasks.update({ id: task.id, status: "queued" });
  f.app.dispatcher.tick();
  expect(f.started).toHaveLength(2);
  f.started[1]!.finish({ ok: false, cancelled: true, message: "Stopped" });
  await settled();
  expect(f.events(task, "agent.handoff_failed")).toHaveLength(0);
  expect(f.started[2]!.request.prompt).toBe(summaryPrompt);
  f.started[2]!.finish({ ok: true, cancelled: false, message: "Note" });
  await settled();
  expect(f.started[3]!.request.prompt).toContain("Note");
  await f.finish();
});

test("closing the app during a summary leaves the task queued with nothing recorded", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.change(task, "codex", gpt, "summary");
  f.reply(task, "Next");
  f.start();
  const stopped = f.app.dispatcher.stop();
  expect(f.started[1]!.cancel).toHaveBeenCalledTimes(1);
  f.started[1]!.finish({ ok: false, cancelled: true, message: "Stopped" });
  await stopped;
  expect(f.app.tasks.get(task.id).status).toBe("queued");
  expect(f.events(task, "agent.handoff_failed")).toHaveLength(0);
  f.restart();
  expect(f.start().prompt).toBe(summaryPrompt);
  f.started[2]!.finish({ ok: true, cancelled: false, message: "Note" });
  await settled();
  await f.finish();
});

test("compaction uses the last turn's agent and effort while a switch is pending", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  f.app.tasks.update({ id: task.id, provider: "codex", effortLevel: "high" });
  expect(f.app.store.compactionRequest(task.id)).toMatchObject({
    provider: "claude",
    request: { model: opus, effort: null, resumeSessionId: "claude-1" },
  });
});

test("Stop and switch hands an interrupted turn to the new agent", async () => {
  const f = setup();
  f.app.settings.update({
    scope: "app",
    projectId: null,
    key: executionLimitsKey,
    value: { global: 1, perProject: 1 },
  });
  const task = f.create();
  f.start("claude-1");
  f.started[0]!.event({ kind: "agent.message", message: "Halfway through" });
  expect(() => f.change(task, "codex", gpt, "new")).toThrow(/current turn/);
  f.change(task, "codex", gpt, "new", true);
  f.app.dispatcher.tick();
  expect(f.started[0]!.cancel).toHaveBeenCalledTimes(1);
  expect(f.started).toHaveLength(1);
  // The model this turn reports while stopping must not replace the one just picked.
  f.started[0]!.event({ kind: "run.session", message: "Late", model: sonnet });
  f.started[0]!.finish({ ok: false, cancelled: true, message: "Stopped" });
  await settled();
  expect(f.app.tasks.get(task.id)).toMatchObject({
    status: "working",
    provider: "codex",
    model: gpt,
  });
  const { prompt } = f.started[1]!.request;
  expect(prompt).toContain("Claude: Halfway through");
  expect(prompt).toContain("stopped before it finished");
  expect(prompt.endsWith(continuePrompt)).toBe(true);
  await f.finish();
  expect(f.app.tasks.get(task.id).status).toBe("pending_approval");
});

/** Queues the reply Bottleneck sends to have conflicts resolved with a one-off choice. */
function resolve(
  f: ReturnType<typeof setup>,
  task: Task,
  turn: { newSession: boolean; model: string | null; effort: string | null },
) {
  f.app.replies.submit(
    { id: task.id, message: "Resolve the conflicts in search.ts" },
    { fromBottleneck: true, turn },
  );
}

test("a resolve turn in a new session leaves the task on its own model and session", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1", "Added the box");
  resolve(f, task, { newSession: true, model: sonnet, effort: "low" });
  const request = f.start("claude-2");
  expect(request).toMatchObject({ model: sonnet, effort: "low" });
  expect(request.resumeSessionId).toBeUndefined();
  expect(request.prompt).toContain(`<original_request>\n${original}\n</original_request>`);
  expect(request.prompt).toContain("Claude: Added the box");
  expect(request.prompt).toContain("Resolve the conflicts in search.ts");
  f.started.at(-1)!.event({ kind: "run.session", message: "Model", model: sonnet });
  await f.finish("Kept both changes");
  expect(f.app.tasks.get(task.id).model).toBe(opus);
  f.reply(task, "Now add tests");
  const next = f.start();
  expect(next).toMatchObject({ model: opus, resumeSessionId: "claude-1" });
  expect(next.prompt).toContain("Claude: Kept both changes");
  expect(next.prompt.endsWith("Now add tests")).toBe(true);
  await f.finish();
  f.reply(task, "And docs");
  expect(f.start()).toMatchObject({ prompt: "And docs", resumeSessionId: "claude-1" });
  expect(f.events(task, "agent.switched")).toHaveLength(0);
  expect(f.report).not.toHaveBeenCalled();
});

test("a resolve turn can use another model in the task's own session", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  resolve(f, task, { newSession: false, model: sonnet, effort: null });
  expect(f.start()).toMatchObject({ model: sonnet, resumeSessionId: "claude-1" });
  await f.finish();
  f.reply(task, "Next");
  expect(f.start()).toMatchObject({ prompt: "Next", model: opus, resumeSessionId: "claude-1" });
});

test("retrying an unfinished resolve turn keeps its model and session", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  resolve(f, task, { newSession: true, model: sonnet, effort: null });
  f.start("claude-2");
  await f.finish("It broke", failed);
  f.app.tasks.update({ id: task.id, status: "queued" });
  expect(f.start()).toMatchObject({ model: sonnet, resumeSessionId: "claude-2" });
});

test("a message added to a waiting resolve makes it the task's usual turn", async () => {
  const f = setup();
  const task = f.create();
  await f.turn("claude-1");
  resolve(f, task, { newSession: true, model: sonnet, effort: null });
  f.reply(task, "Also rename it");
  const request = f.start();
  expect(request).toMatchObject({ model: opus, resumeSessionId: "claude-1" });
  expect(request.prompt).toContain("Resolve the conflicts in search.ts");
  expect(request.prompt).toContain("Also rename it");
});
