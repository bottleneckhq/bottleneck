import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "#schema";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createTasksService } from "../services/tasks.js";
import { createSettingsService } from "../services/settings.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createExecutionStore } from "./store.js";
import { createExecutionPermissions } from "./permissions.js";
import { createDispatcher } from "./dispatcher.js";
import type {
  PermissionRequest,
  SessionEvent,
  SessionRequest,
  SessionResult,
} from "../agents/types.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "bottleneck-permission-"));
  const db = openDatabase(join(root, "test.db"));
  migrate(db, migrations);
  cleanups.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const deviceId = uuidv7(),
    projectId = uuidv7(),
    now = Date.now();
  createProjectsRepository(db).insert(
    {
      id: projectId,
      name: "Test",
      defaultBranch: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      deviceId,
    },
    { projectId, deviceId, repoPath: root, extraDirectoryPaths: [], updatedAt: now },
  );
  const tasks = createTasksService(db, deviceId),
    settings = createSettingsService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, settings);
  const permissions = createExecutionPermissions(db, tasks, settings, store);
  const task = tasks.create({ projectId, provider: "claude", title: "Work", body: "Do it" });
  const start = () => {
    tasks.update({ id: task.id, status: "queued" });
    const turn = store.start(task);
    return { run: turn.run, request: permissions.begin(turn.run, turn.request) };
  };
  return { db, deviceId, task, tasks, settings, store, permissions, start };
}

test("native mode persists without starting a run, and unsupported/full-access modes reject", async () => {
  const f = fixture();
  await f.permissions.setMode(f.task.id, "plan");
  expect(f.permissions.get(f.task.id)).toMatchObject({
    selectedMode: "plan",
    effectiveMode: null,
    sandboxEnabled: null,
    runId: null,
  });
  expect(f.store.runs.list()).toHaveLength(0);
  await expect(f.permissions.setMode(f.task.id, "danger-full-access")).rejects.toThrow(
    "not available",
  );
  const fresh = createExecutionPermissions(f.db, f.tasks, f.settings, f.store);
  expect(fresh.get(f.task.id).selectedMode).toBe("plan");
});

test("choosing a mode on an unassigned draft keeps its agent unassigned", async () => {
  const f = fixture();
  const task = f.tasks.create({ projectId: f.task.projectId, title: "Draft", body: "" });
  await f.permissions.setMode(task.id, "plan");
  expect(f.tasks.get(task.id).provider).toBeNull();
  f.settings.update({
    scope: "app",
    projectId: null,
    key: "agent.defaults",
    value: { provider: "claude" },
  });
  f.tasks.update({ id: task.id, status: "queued" });
  const turn = f.store.start(f.tasks.get(task.id));
  const request = f.permissions.begin(turn.run, turn.request);
  // Codex's Plan choice does not carry over to the Claude default.
  expect(turn.run.provider).toBe("claude");
  expect(request).toMatchObject({ permissionMode: "manual" });
});

test("a provider default applies to unassigned drafts and is saved when they start", async () => {
  const f = fixture();
  const visibility = { scope: "app", projectId: null, key: "agent.visibility" } as const;
  const task = f.tasks.create({ projectId: f.task.projectId, title: "Draft", body: "Work" });
  f.settings.update({ ...visibility, value: { defaultModes: { codex: "fullAccess" } } });

  expect(f.permissions.get(task.id).selectedMode).toBe("fullAccess");
  expect(f.permissions.get(f.task.id).selectedMode).toBe("manual");
  await f.permissions.setMode(f.task.id, "plan");

  f.tasks.update({ id: task.id, status: "queued" });
  const turn = f.store.start(f.tasks.get(task.id));
  expect(f.permissions.begin(turn.run, turn.request).permissionMode).toBe("fullAccess");
  f.store.finish(turn.run.id, { ok: true, cancelled: false, message: "Done" });
  f.permissions.end(turn.run.id);

  f.settings.update({ ...visibility, value: { defaultModes: { codex: "plan", claude: "auto" } } });
  expect(f.permissions.get(task.id).selectedMode).toBe("fullAccess");
  expect(f.permissions.get(f.task.id).selectedMode).toBe("plan");
});

test("setting a default leaves a previously started task on its original fallback", () => {
  const f = fixture();
  const { run } = f.start();
  f.store.finish(run.id, { ok: true, cancelled: false, message: "Done" });
  f.permissions.end(run.id);
  f.settings.update({
    scope: "app",
    projectId: null,
    key: "agent.visibility",
    value: { defaultModes: { claude: "fullAccess" } },
  });
  expect(f.permissions.get(f.task.id).selectedMode).toBe("manual");
});

test.each([
  ["a saved Plan mode", "permissionMode", { provider: "claude", mode: "plan" }],
  ["legacy read-only access", "execution", { sandbox: "read-only" }],
])("%s stays read-only after the draft moves to another project", (_name, key, value) => {
  const f = fixture();
  const root = mkdtempSync(join(tmpdir(), "bottleneck-permission-target-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const projects = createProjectsRepository(f.db);
  const target = { ...projects.get(f.task.projectId)!, id: uuidv7(), name: "Target" };
  projects.insert(target, {
    projectId: target.id,
    deviceId: f.deviceId,
    repoPath: root,
    extraDirectoryPaths: [],
    updatedAt: target.updatedAt,
  });
  f.settings.update({
    scope: "project",
    projectId: f.task.projectId,
    key: `tasks.${f.task.id}.${key}`,
    value,
  });

  f.tasks.update({ id: f.task.id, projectId: target.id, status: "queued" });
  expect(f.permissions.get(f.task.id).selectedMode).toBe("plan");
  const turn = f.store.start(f.tasks.get(f.task.id));
  expect(f.permissions.begin(turn.run, turn.request)).toMatchObject({
    permissionMode: "plan",
    sandbox: "read-only",
  });
});

test("a pending approval retains the live run; a reply is saved without queueing another run", async () => {
  const f = fixture(),
    { run, request } = f.start();
  request.permissions!.ready("manual", true);
  const decision = request.permissions!.ask({
    key: "native-request",
    kind: "tool",
    title: "Run tests",
    detail: "pnpm test",
    canAllow: true,
  });
  expect(f.tasks.get(f.task.id)).toMatchObject({
    status: "needs_input",
    needsInputReason: "permission",
  });
  createTaskRepliesService(f.db, f.deviceId, f.tasks).submit({
    id: f.task.id,
    message: "Also check the build",
  });
  expect(f.tasks.get(f.task.id).status).toBe("needs_input");
  const id = f.permissions.get(f.task.id).requests[0]!.id;
  f.permissions.resolve(f.task.id, id, "allow");
  expect(await decision).toEqual({ decision: "allow" });
  expect(f.tasks.get(f.task.id).status).toBe("working");
  expect(f.store.runs.get(run.id)?.status).toBe("running");
  expect(() => f.permissions.resolve(f.task.id, id, "allow")).toThrow("expired");
});

test("a host cannot approve an unsandboxed request or resolve another task's request", async () => {
  const f = fixture(),
    { request } = f.start();
  const decision = request.permissions!.ask({
    key: "escape",
    kind: "permission",
    title: "Escape",
    detail: "",
    canAllow: false,
  });
  const id = f.permissions.get(f.task.id).requests[0]!.id;
  const other = f.tasks.create({ projectId: f.task.projectId, title: "Other", body: "" });
  expect(() => f.permissions.resolve(other.id, id, "allow")).toThrow("expired");
  expect(() => f.permissions.resolve(f.task.id, id, "allow")).toThrow("cannot be approved");
  f.permissions.resolve(f.task.id, id, "deny", "Stay in the project");
  expect(await decision).toEqual({ decision: "deny", note: "Stay in the project" });
});

test("the active label stays unchanged until a mode switch is acknowledged; failures preserve the choice", async () => {
  const f = fixture(),
    { run, request } = f.start();
  request.permissions!.ready("manual", true);
  let acknowledge!: () => void;
  f.permissions.attach(run.id, {
    cancel() {},
    done: new Promise(() => {}),
    setMode: () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve;
      }),
  });
  const change = f.permissions.setMode(f.task.id, "auto");
  expect(f.permissions.get(f.task.id)).toMatchObject({
    selectedMode: "manual",
    effectiveMode: "manual",
    pendingMode: "auto",
  });
  acknowledge();
  await change;
  expect(f.permissions.get(f.task.id)).toMatchObject({
    selectedMode: "auto",
    effectiveMode: "auto",
    pendingMode: null,
  });
  f.permissions.attach(run.id, {
    cancel() {},
    done: new Promise(() => {}),
    setMode: async () => {
      throw new Error("Native policy denied the switch");
    },
  });
  expect(f.permissions.get(f.task.id).modes.find((mode) => mode.id === "plan")).toMatchObject({
    available: false,
    unavailableReason: expect.stringContaining("Stop"),
  });
  await expect(f.permissions.setMode(f.task.id, "bypassPermissions")).rejects.toThrow(
    "denied the switch",
  );
  expect(f.permissions.get(f.task.id)).toMatchObject({
    selectedMode: "auto",
    effectiveMode: "auto",
    pendingMode: null,
  });
});

test("ending a run expires callbacks and a fresh coordinator cannot replay approvals", async () => {
  const f = fixture(),
    { run, request } = f.start();
  const answer = request.permissions!.ask({
    key: "1",
    kind: "tool",
    title: "A",
    detail: "",
    canAllow: true,
  });
  const id = f.permissions.get(f.task.id).requests[0]!.id;
  f.permissions.end(run.id);
  expect(await answer).toMatchObject({ decision: "deny" });
  expect(f.permissions.get(f.task.id).requests).toEqual([]);
  const fresh = createExecutionPermissions(f.db, f.tasks, f.settings, f.store);
  expect(() => fresh.resolve(f.task.id, id, "allow")).toThrow("expired");
});

test("an audit/note transaction failure retains the original pending action for a safe retry", async () => {
  const f = fixture(),
    { request } = f.start();
  request.permissions!.ready("manual", true);
  const decision = request.permissions!.ask({
    key: "atomic",
    kind: "tool",
    title: "Run",
    detail: "",
    canAllow: true,
  });
  const id = f.permissions.get(f.task.id).requests[0]!.id;
  f.db.exec(
    "CREATE TRIGGER fail_note BEFORE INSERT ON events WHEN NEW.kind = 'user.message' BEGIN SELECT RAISE(ABORT, 'Note unavailable'); END",
  );
  expect(() => f.permissions.resolve(f.task.id, id, "allow", "A note")).toThrow("Note unavailable");
  expect(f.permissions.get(f.task.id).requests).toHaveLength(1);
  expect(f.tasks.get(f.task.id).status).toBe("needs_input");
  f.db.exec("DROP TRIGGER fail_note");
  f.permissions.resolve(f.task.id, id, "deny");
  expect(await decision).toEqual({ decision: "deny" });
});

test("dispatcher keeps a paused process and cancellation holds its slot until actual close", async () => {
  const f = fixture();
  let request!: SessionRequest;
  let close!: (result: SessionResult) => void;
  const cancel = vi.fn();
  const dispatcher = createDispatcher(
    f.store,
    {
      start(next) {
        request = next;
        return {
          cancel,
          done: new Promise((resolve) => {
            close = resolve;
          }),
        };
      },
    },
    vi.fn(),
    f.permissions,
  );
  f.tasks.update({ id: f.task.id, status: "queued" });
  dispatcher.tick();
  const answer = request.permissions!.ask({
    key: "pending",
    kind: "tool",
    title: "A",
    detail: "",
    canAllow: true,
  });
  dispatcher.tick();
  expect(cancel).not.toHaveBeenCalled();
  f.tasks.update({ id: f.task.id, status: "draft" });
  dispatcher.tick();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(f.store.active()).toHaveLength(1);
  expect(await answer).toMatchObject({ decision: "deny" });
  close({ ok: false, cancelled: true, message: "Stopped" });
  await vi.waitFor(() => expect(f.store.active()).toHaveLength(0));
});

test.each([
  ["codex", "default"],
  ["claude", "manual"],
  ["grok", "default"],
  ["antigravity", "default"],
] as const)(
  "%s switches across Full Access by continuing its recorded session",
  async (provider, mode) => {
    const f = fixture();
    const task = f.tasks.create({
      projectId: f.task.projectId,
      provider,
      title: "Switch",
      body: "Do it",
    });
    const turns: {
      request: SessionRequest;
      close: (result: SessionResult) => void;
      cancel: () => void;
    }[] = [];
    const dispatcher = createDispatcher(
      f.store,
      {
        start(request, event) {
          const cancel = vi.fn();
          let close!: (result: SessionResult) => void;
          const done = new Promise<SessionResult>((resolve) => {
            close = resolve;
          });
          turns.push({ request, close, cancel });
          event({ kind: "run.session", message: "Started", sessionId: "recorded-session" });
          return { cancel, done };
        },
      },
      vi.fn(),
      f.permissions,
    );
    f.tasks.update({ id: task.id, status: "queued" });
    dispatcher.tick();
    const first = turns[0]!;
    first.request.permissions!.ready(mode, true);
    const pending = first.request.permissions!.ask({
      key: "blocked-command",
      kind: "tool",
      title: "Run tests",
      detail: "",
      canAllow: true,
    });
    const stopped = { ok: false, cancelled: true, message: "Stopped" };
    expect(await f.permissions.setMode(task.id, "fullAccess")).toMatchObject({
      effectiveMode: mode,
      pendingMode: "fullAccess",
      sandboxEnabled: true,
    });
    expect(first.cancel).toHaveBeenCalledTimes(1);
    expect(turns).toHaveLength(1);
    first.close(stopped);
    expect(await pending).toMatchObject({ decision: "deny" });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    const second = turns[1]!;
    expect(second.request).toMatchObject({
      resumeSessionId: "recorded-session",
      permissionMode: "fullAccess",
      cwd: first.request.cwd,
    });
    expect(second.request.prompt).toContain("Continue the current task");
    expect(f.permissions.get(task.id).effectiveMode).toBeNull();
    second.request.permissions!.ready("fullAccess", false);
    await f.permissions.setMode(task.id, mode);
    second.close(stopped);
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect(turns[2]!.request).toMatchObject({
      resumeSessionId: "recorded-session",
      permissionMode: mode,
    });
    // A user stop during a switch must cancel the queued continuation.
    turns[2]!.request.permissions!.ready(mode, true);
    await f.permissions.setMode(task.id, "fullAccess");
    f.tasks.update({ id: task.id, status: "draft" });
    turns[2]!.close(stopped);
    await vi.waitFor(() => expect(f.store.active()).toHaveLength(0));
    expect(turns).toHaveLength(3);
    expect(f.permissions.get(task.id).selectedMode).toBe(mode);
  },
);

test("deleting a task waiting for permission does not block other finishes or starts", async () => {
  const f = fixture();
  const report = vi.fn();
  f.settings.update({
    scope: "app",
    projectId: null,
    key: "execution.limits",
    value: { global: 32, perProject: 32 },
  });
  const turns: { request: SessionRequest; close: (result: SessionResult) => void }[] = [];
  const dispatcher = createDispatcher(
    f.store,
    {
      start(request) {
        const done = new Promise<SessionResult>((close) => turns.push({ request, close }));
        return { cancel: vi.fn(), done };
      },
    },
    report,
    f.permissions,
  );
  const queue = (title: string) => {
    const task = f.tasks.create({ projectId: f.task.projectId, title, body: "Work" });
    return f.tasks.update({ id: task.id, status: "queued" });
  };
  f.tasks.update({ id: f.task.id, status: "queued" });
  dispatcher.tick();
  const answer = turns[0]!.request.permissions!.ask({
    key: "pending",
    kind: "tool",
    title: "A",
    detail: "",
    canAllow: true,
  });
  const other = queue("Already running");
  dispatcher.tick();
  f.tasks.archive(f.task.id);
  dispatcher.tick();
  turns[0]!.close({ ok: false, cancelled: true, message: "Stopped" });
  turns[1]!.close({ ok: true, cancelled: false, message: "Done" });
  await Promise.resolve();
  const next = queue("Next");
  dispatcher.tick();
  expect(report).not.toHaveBeenCalled();
  expect(f.tasks.get(other.id).status).toBe("pending_approval");
  expect(f.tasks.get(next.id).status).toBe("working");
  expect(f.store.active().map((run) => run.taskId)).toEqual([next.id]);
  expect(await answer).toMatchObject({ decision: "deny" });
});

describe("questions paused for later", () => {
  const question = {
    id: "1",
    header: "When",
    question: "When should it run?",
    options: [
      { label: "Now", description: "" },
      { label: "Later", description: "" },
    ],
    multiSelect: false,
    allowsOther: true,
    secret: false,
  };
  const asking = {
    key: "q",
    kind: "question" as const,
    title: "Claude needs an answer",
    detail: "When should it run?",
    canAllow: false,
    questions: [question],
  };
  const stopped = { ok: false, cancelled: true, message: "Claude stopped" };

  /** A dispatcher over the fixture's database; calling it again is an app relaunch. */
  function launch(f: ReturnType<typeof fixture>) {
    const started: {
      request: SessionRequest;
      event: (event: SessionEvent) => void;
      close: (result: SessionResult) => void;
      cancel: ReturnType<typeof vi.fn>;
    }[] = [];
    const tasks = createTasksService(f.db, f.deviceId);
    const settings = createSettingsService(f.db, f.deviceId);
    const store = createExecutionStore(f.db, f.deviceId, tasks, settings);
    const permissions = createExecutionPermissions(f.db, tasks, settings, store);
    const report = vi.fn();
    const dispatcher = createDispatcher(
      store,
      {
        start(request, event) {
          let close!: (result: SessionResult) => void;
          const done = new Promise<SessionResult>((resolve) => {
            close = resolve;
          });
          const cancel = vi.fn();
          started.push({ request, event, close, cancel });
          return { cancel, done };
        },
      },
      report,
      permissions,
    );
    store.recover();
    const pause = () =>
      tasks.update({ id: f.task.id, status: "needs_input", needsInputReason: "question" });
    const requests = () => permissions.get(f.task.id).requests;
    const close = async (index: number, result: SessionResult = stopped) => {
      started[index]!.close(result);
      await vi.waitFor(() =>
        expect(store.active().some((run) => run.taskId === f.task.id)).toBe(false),
      );
    };
    return { started, tasks, store, permissions, dispatcher, report, pause, requests, close };
  }
  function ask(app: ReturnType<typeof launch>, index = 0, request: PermissionRequest = asking) {
    const { permissions } = app.started[index]!.request;
    permissions!.ready(app.started[index]!.request.permissionMode!, true);
    return permissions!.ask(request);
  }
  function begin(f = fixture()) {
    const app = launch(f);
    f.tasks.update({ id: f.task.id, status: "queued" });
    app.dispatcher.tick();
    app.started[0]!.event({ kind: "run.session", message: "Started", sessionId: "session-1" });
    return { f, app };
  }

  test("pausing frees the slot, and the question survives a rebuild and resumes its session", async () => {
    const { f, app } = begin();
    const next = f.tasks.create({
      projectId: f.task.projectId,
      provider: "claude",
      title: "Next",
      body: "",
    });
    const answer = ask(app);
    const [request] = app.requests();
    app.pause();
    app.dispatcher.tick();
    expect(app.started[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(await answer).toMatchObject({ decision: "deny" });
    expect(app.dispatcher.isIdle()).toBe(false);
    await app.close(0);
    expect(app.dispatcher.isIdle()).toBe(true);
    expect(app.tasks.get(f.task.id)).toMatchObject({
      status: "needs_input",
      needsInputReason: "question",
    });
    f.tasks.update({ id: next.id, status: "queued" });
    app.dispatcher.tick();
    expect(app.started).toHaveLength(2);
    app.started[1]!.close({ ok: true, cancelled: false, message: "Done" });
    await vi.waitFor(() => expect(app.dispatcher.isIdle()).toBe(true));

    const relaunched = launch(f);
    expect(relaunched.requests()).toEqual([request]);
    expect(relaunched.permissions.get(f.task.id).runId).toBeNull();
    relaunched.permissions.answer(f.task.id, request!.id, { "1": ["Later"] });
    expect(relaunched.requests()).toEqual([]);
    expect(relaunched.tasks.get(f.task.id).status).toBe("queued");
    relaunched.dispatcher.tick();
    expect(relaunched.started[0]!.request).toMatchObject({
      resumeSessionId: "session-1",
      prompt: "Question: When should it run?\nAnswer: Later",
    });
    expect(() => relaunched.permissions.answer(f.task.id, request!.id, { "1": ["Now"] })).toThrow(
      "expired",
    );
    await relaunched.close(0);
  });

  test("a queued task takes the slot only after the paused process exits", async () => {
    const { f, app } = begin();
    const next = f.tasks.create({
      projectId: f.task.projectId,
      provider: "claude",
      title: "Next",
      body: "",
    });
    f.tasks.update({ id: next.id, status: "queued" });
    void ask(app);
    app.dispatcher.tick();
    app.pause();
    app.dispatcher.tick();
    app.dispatcher.tick();
    expect(app.started).toHaveLength(1);
    await app.close(0);
    expect(app.started).toHaveLength(2);
    expect(f.tasks.get(next.id).status).toBe("working");
  });

  test("an answer sent while the paused process is exiting waits for it", async () => {
    const { f, app } = begin();
    void ask(app);
    app.pause();
    app.dispatcher.tick();
    app.permissions.answer(f.task.id, app.requests()[0]!.id, { "1": ["Now"] });
    app.dispatcher.tick();
    expect(app.started).toHaveLength(1);
    expect(app.tasks.get(f.task.id).status).toBe("queued");
    app.started[0]!.close(stopped);
    await vi.waitFor(() => expect(app.started).toHaveLength(2));
    expect(app.started[1]!.request.resumeSessionId).toBe("session-1");
  });

  test("quitting or crashing on an unpaused question keeps it", async () => {
    const quit = begin();
    void ask(quit.app);
    const stopping = quit.app.dispatcher.stop();
    quit.app.started[0]!.close(stopped);
    await stopping;
    expect(quit.f.tasks.get(quit.f.task.id)).toMatchObject({
      status: "needs_input",
      needsInputReason: "question",
    });
    expect(launch(quit.f).requests()).toHaveLength(1);

    const crash = begin();
    void ask(crash.app);
    const relaunched = launch(crash.f);
    expect(crash.f.tasks.get(crash.f.task.id).status).toBe("needs_input");
    expect(relaunched.requests()).toHaveLength(1);
    expect(relaunched.store.active()).toHaveLength(0);
  });

  test("answering a paused follow-up does not resend that follow-up", async () => {
    const { f, app } = begin();
    await app.close(0, { ok: true, cancelled: false, message: "Done" });
    const replies = createTaskRepliesService(f.db, f.deviceId, f.tasks);
    replies.submit({ id: f.task.id, message: "Also update the docs" });
    app.dispatcher.tick();
    expect(app.started[1]!.request.prompt).toBe("Also update the docs");
    void ask(app, 1);
    app.pause();
    app.dispatcher.tick();
    await app.close(1);
    app.permissions.answer(f.task.id, app.requests()[0]!.id, { "1": ["Now"] });
    app.dispatcher.tick();
    expect(app.started[2]!.request.prompt).toBe("Question: When should it run?\nAnswer: Now");
    // A failed answer turn is still an ordinary retry.
    await app.close(2, { ok: false, cancelled: false, message: "Network failed" });
    f.tasks.update({ id: f.task.id, status: "queued" });
    app.dispatcher.tick();
    expect(app.started[3]!.request.prompt).toBe("Question: When should it run?\nAnswer: Now");
  });

  test("a paused plan can be approved into its chosen mode or sent back with feedback", async () => {
    for (const [reply, mode, prompt] of [
      ["Approve with Accept edits", "acceptEdits", "Plan approved. Implement it."],
      ["constructor", "plan", "Question: Approve this plan?\nAnswer: constructor"],
    ] as const) {
      const f = fixture();
      await f.permissions.setMode(f.task.id, "plan");
      const { app } = begin(f);
      void ask(app, 0, {
        ...asking,
        questions: [
          {
            ...question,
            id: "plan",
            question: "Approve this plan?",
            options: [{ label: "Approve with Accept edits", description: "" }],
          },
        ],
        planModes: { "Approve with Accept edits": "acceptEdits" },
      });
      app.pause();
      app.dispatcher.tick();
      await app.close(0);
      app.permissions.answer(f.task.id, app.requests()[0]!.id, { plan: [reply] });
      app.dispatcher.tick();
      expect(app.started[1]!.request).toMatchObject({
        permissionMode: mode,
        prompt,
        resumeSessionId: "session-1",
      });
    }
  });

  test("invalid answers leave a paused question in place, and skipping resumes without one", async () => {
    const { f, app } = begin();
    void ask(app);
    app.pause();
    app.dispatcher.tick();
    await app.close(0);
    const id = app.requests()[0]!.id;
    expect(() => app.permissions.answer(f.task.id, id, {})).toThrow("Answer");
    expect(() => app.permissions.answer(f.task.id, id, { other: ["Now"] })).toThrow("match");
    expect(() => app.permissions.resolve(f.task.id, id, "allow")).toThrow("expired");
    expect(app.requests()).toHaveLength(1);
    app.permissions.resolve(f.task.id, id, "deny");
    app.dispatcher.tick();
    expect(app.started[1]!.request.prompt).toContain(
      "I skipped your question: When should it run?",
    );
  });

  test("answered questions, secret questions, and tool approvals are never kept", async () => {
    const answered = begin();
    void ask(answered.app);
    answered.app.permissions.answer(answered.f.task.id, answered.app.requests()[0]!.id, {
      "1": ["Now"],
    });
    const secret = begin();
    void ask(secret.app, 0, { ...asking, questions: [{ ...question, secret: true }] });
    const tool = begin();
    void ask(tool.app, 0, { key: "t", kind: "tool", title: "Run", detail: "", canAllow: true });
    for (const { app } of [answered, secret, tool]) {
      app.pause();
      app.dispatcher.tick();
      await app.close(0);
      expect(app.requests()).toEqual([]);
    }
  });

  test("a task restarted from scratch drops its paused question", async () => {
    const { f, app } = begin();
    void ask(app);
    app.pause();
    app.dispatcher.tick();
    await app.close(0);
    f.tasks.update({ id: f.task.id, status: "queued" });
    app.dispatcher.tick();
    await app.close(1);
    app.pause();
    expect(app.requests()).toEqual([]);
  });
});
