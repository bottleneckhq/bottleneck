import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient } from "#api";
import { GENERAL_PROJECT_ID, uuidv7 } from "#schema";
import { afterEach, expect, test, vi } from "vitest";

import type { AgentAdapter, SessionEvent, SessionRequest, SessionResult } from "../agents/types.js";
import { botIdentity, botInstructions } from "../bot.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createDispatcher } from "../execution/dispatcher.js";
import { handoffLimit } from "../execution/handoff.js";
import { createExecutionStore } from "../execution/store.js";
import { ensureGeneralProject } from "../general.js";
import { createHandlers } from "../handlers.js";
import { handleInvoke } from "../ipc/router.js";
import { permissionModeKey } from "../../shared/execution.js";
import { openCodeMode } from "../../shared/permission-modes.js";
import { createEventsRepository } from "../repositories/events.js";
import { createConversationsService } from "./conversations.js";
import { createProjectsService } from "./projects.js";
import { createSettingsService } from "./settings.js";
import { createTaskRepliesService } from "./task-replies.js";
import { createTasksService } from "./tasks.js";

const databases: Database[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const db of databases.splice(0)) db.close();
});

async function setup() {
  const db = openDatabase(":memory:");
  databases.push(db);
  migrate(db, migrations);
  const deviceId = uuidv7();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bottleneck-conversation-")));
  roots.push(root);
  await ensureGeneralProject(db, deviceId, { root, mods: join(root, "mods") });
  const tasks = createTasksService(db, deviceId);
  const settings = createSettingsService(db, deviceId);
  const bot = join(root, "bots", "bot");
  const store = createExecutionStore(db, deviceId, tasks, settings, Date.now, undefined, bot);
  const started: {
    request: SessionRequest;
    event: (event: SessionEvent) => void;
    finish: (result: SessionResult) => void;
  }[] = [];
  /** Moves the clock that conversations judge idle time by. */
  const clock = { ahead: 0 };
  const adapter: AgentAdapter = {
    start(request, onEvent) {
      const fresh = started.length ? `session-${started.length}` : "session";
      const sessionId = request.resumeSessionId ?? fresh;
      onEvent({ kind: "run.session", message: "Started", sessionId });
      let finish!: (result: SessionResult) => void;
      const done = new Promise<SessionResult>((resolve) => (finish = resolve));
      started.push({ request, event: onEvent, finish });
      return { done, cancel: () => finish({ ok: false, cancelled: true, message: "Stopped" }) };
    },
  };
  const notify = vi.fn();
  const dispatcher = createDispatcher(store, adapter, vi.fn(), notify);
  const replies = createTaskRepliesService(db, deviceId, tasks);
  const handlers = createHandlers({
    appVersion: "0.0.0",
    projects: createProjectsService(db, deviceId),
    tasks,
    settings,
    events: createEventsRepository(db),
    replies,
    conversations: createConversationsService(
      db,
      deviceId,
      tasks,
      replies,
      () => Date.now() + clock.ahead,
    ),
    onTasksChanged: dispatcher.tick,
  });
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (request) => {
      const result = await handleInvoke(handlers, request, true);
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
      return result.data;
    },
  });
  async function reply(index: number, message = "Here is what I found") {
    started[index]!.finish({ ok: true, cancelled: false, message });
    await Promise.resolve();
  }
  /** One finished turn whose last request had this much context. */
  async function turn(index: number, contextTokens: number, message: string) {
    started[index]!.event({
      kind: "session.cache",
      message: "",
      cache: { model: "m", contextTokens, reads: 0, writes: contextTokens, lifetimeMs: null },
    });
    started[index]!.event({ kind: "agent.message", message });
    await reply(index, message);
  }
  const dividers = (taskId: string) =>
    createEventsRepository(db)
      .list({ taskId })
      .filter((event) => event.kind === "agent.context_fresh")
      .map((event) => event.message);
  return {
    client,
    tasks,
    settings,
    started,
    notify,
    dispatcher,
    reply,
    db,
    store,
    root,
    bot,
    clock,
    turn,
    dividers,
  };
}

test("one conversation continues across messages and never lists as a task", async () => {
  const { client, started, notify, reply } = await setup();
  expect(await client.call("conversations.current", {})).toEqual({ task: null });

  const first = await client.call("conversations.send", { message: "Hello", provider: "claude" });
  expect(first.task).toMatchObject({ projectId: GENERAL_PROJECT_ID, provider: "claude" });
  expect(started[0]!.request.prompt).toBe("Hello");
  await reply(0);
  // Nothing to review, so no "Ready for review" notification.
  expect(notify).not.toHaveBeenCalled();

  const second = await client.call("conversations.send", { message: "And today?" });
  expect(second.task.id).toBe(first.task.id);
  expect(started[1]!.request.prompt).toContain("And today?");
  await reply(1);

  expect((await client.call("conversations.current", {})).task?.id).toBe(first.task.id);
  expect((await client.call("tasks.list", {})).tasks).toEqual([]);
  expect((await client.call("tasks.list", { projectId: GENERAL_PROJECT_ID })).tasks).toEqual([]);
});

test("a failed turn still notifies", async () => {
  const { client, started, notify } = await setup();
  await client.call("conversations.send", { message: "Hello" });
  started[0]!.finish({ ok: false, cancelled: false, message: "The agent crashed" });
  await Promise.resolve();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "needs_input" }));
});

test("the conversation doesn't wait for, or take, General's slot", async () => {
  const { client, tasks, started, reply } = await setup();
  const queue = async (title: string) => {
    const { id } = tasks.create({ projectId: GENERAL_PROJECT_ID, title, body: title });
    await client.call("tasks.update", { id, status: "queued" });
    return id;
  };
  await queue("First");
  await client.call("conversations.send", { message: "Hello" });
  expect(started.map(({ request }) => request.prompt)).toEqual(["First", "Hello"]);

  await reply(0);
  const next = await queue("Second");
  expect(tasks.get(next).status).toBe("working");
  const last = await queue("Third");
  expect(tasks.get(last).status).toBe("queued");
  await reply(1);
  expect(tasks.get(last).status).toBe("queued");
  await reply(2);
  await reply(3);
});

test("a message sent after stopping before the first run keeps both messages", async () => {
  const { client, tasks, settings, started, dispatcher, reply } = await setup();
  settings.update({
    scope: "app",
    projectId: null,
    key: "execution.limits",
    value: { global: 1 },
  });
  const { id } = tasks.create({ projectId: GENERAL_PROJECT_ID, title: "Busy", body: "Busy" });
  await client.call("tasks.update", { id, status: "queued" });
  const { task } = await client.call("conversations.send", { message: "One" });
  expect(task.status).toBe("queued");
  await client.call("tasks.update", { id: task.id, status: "draft" });
  await client.call("conversations.send", { message: "Two" });
  await reply(0);
  dispatcher.tick();
  expect(started[1]!.request.prompt).toBe("One\n\nTwo");
  await reply(1);
});

test("deleting the conversation starts over", async () => {
  const { client, started, reply } = await setup();
  const { task } = await client.call("conversations.send", { message: "Hello" });
  await reply(0);
  await client.call("tasks.delete", { id: task.id });
  expect(await client.call("conversations.current", {})).toEqual({ task: null });
  const next = await client.call("conversations.send", { message: "Fresh" });
  expect(next.task.id).not.toBe(task.id);
  expect(started[1]!.request).toMatchObject({ prompt: "Fresh" });
  expect(started[1]!.request.resumeSessionId).toBeUndefined();
  await reply(1);
});

test("a conversation runs as Bot in its own folder; other General tasks don't", async () => {
  const { client, tasks, started, reply, store, root, bot } = await setup();
  await client.call("conversations.send", { message: "Hello", provider: "grok" });
  await reply(0);
  await client.call("conversations.send", { message: "Again" });
  await reply(1);
  const inBotFolder = { cwd: bot, extraDirectories: [root], instructions: botInstructions(bot) };
  expect(started[0]!.request).toMatchObject(inBotFolder);
  expect(started[1]!.request).toMatchObject({ ...inBotFolder, resumeSessionId: "session" });

  const { id } = tasks.create({
    projectId: GENERAL_PROJECT_ID,
    title: "Other",
    body: "Other",
    provider: "claude",
  });
  await client.call("tasks.update", { id, status: "queued" });
  await reply(2);
  expect(started[2]!.request).toMatchObject({ cwd: root, extraDirectories: [] });
  expect(started[2]!.request.instructions).toBeUndefined();
  expect(store.compactionRequest(id).request).toMatchObject({ cwd: root });
});

test.each([
  ["claude", true],
  ["codex", true],
  ["antigravity", true],
  // These find a saved session only from the folder it started in.
  ["grok", false],
  ["opencode", false],
] as const)(
  "a conversation from before the bot's folder keeps its %s session",
  async (provider, moves) => {
    const { client, tasks, settings, started, reply, db, store, root, bot } = await setup();
    const { id } = tasks.create({
      projectId: GENERAL_PROJECT_ID,
      title: "Bottleneck agent",
      body: "Hello",
      provider,
    });
    settings.update({
      scope: "project",
      projectId: GENERAL_PROJECT_ID,
      key: permissionModeKey(id),
      value: { provider, mode: provider === "opencode" ? openCodeMode : "default" },
    });
    await client.call("tasks.update", { id, status: "queued" });
    await reply(0);
    expect(started[0]!.request.cwd).toBe(root);
    db.prepare("UPDATE tasks SET extra = ? WHERE id = ?").run('{"conversation":{}}', id);

    for (const index of [1, 2]) {
      await client.call("conversations.send", { message: "Again" });
      await reply(index);
      expect(started[index]!.request).toMatchObject({
        resumeSessionId: "session",
        cwd: moves ? bot : root,
        extraDirectories: moves ? [root] : [],
      });
    }
    if (provider === "claude" || provider === "codex")
      expect(store.compactionRequest(id).request).toMatchObject({
        cwd: bot,
        instructions: botInstructions(bot),
      });
  },
);

test("each new conversation starts with the memory file as it is; other tasks don't", async () => {
  const { client, tasks, started, reply, store, bot } = await setup();
  mkdirSync(bot, { recursive: true });
  const file = join(bot, "memory.md");
  const instructions = (index: number) => started[index]!.request.instructions ?? "";

  writeFileSync(file, "- [everything] Answer in haiku. (user asked)\n");
  const { task: first } = await client.call("conversations.send", {
    message: "Hello",
    provider: "claude",
  });
  await reply(0);
  expect(instructions(0)).toContain(botIdentity);
  expect(instructions(0)).toContain("Answer in haiku");
  expect(started[0]!.request.providerMemory).toBe(false);
  expect(store.compactionRequest(first.id).request).toMatchObject({
    instructions: instructions(0),
    providerMemory: false,
  });

  // The user edits the file by hand, then starts over.
  writeFileSync(file, "- [everything] Answer in French. (user asked)\n");
  await client.call("tasks.delete", { id: first.id });
  await client.call("conversations.send", { message: "Hello", provider: "codex" });
  await reply(1);
  expect(instructions(1)).toContain("Answer in French");
  expect(instructions(1)).not.toContain("haiku");

  const { id } = tasks.create({
    projectId: GENERAL_PROJECT_ID,
    title: "Other",
    body: "Other",
    provider: "claude",
  });
  await client.call("tasks.update", { id, status: "queued" });
  await reply(2);
  expect(JSON.stringify(started[2]!.request)).not.toMatch(/French|memory/i);
});

const minute = 60_000;

test.each([
  ["claude", 59, 61],
  ["codex", 119, 121],
] as const)(
  "a large %s session is replaced once its cache has expired",
  async (provider, warm, cold) => {
    const { client, started, turn, clock, dividers } = await setup();
    const { task } = await client.call("conversations.send", { message: "Plan my day", provider });
    await turn(0, 80_000, "Start with the release.");

    clock.ahead = warm * minute;
    await client.call("conversations.send", { message: "Why?" });
    expect(started[1]!.request).toMatchObject({ resumeSessionId: "session", prompt: "Why?" });
    await turn(1, 90_000, "It has a deadline.");
    expect(dividers(task.id)).toEqual([]);

    clock.ahead = cold * minute;
    await client.call("conversations.send", { message: "What is left?" });
    const { prompt, resumeSessionId } = started[2]!.request;
    expect(resumeSessionId).toBeUndefined();
    expect(prompt).toContain(
      "User: Plan my day\n\nBot: Start with the release.\n\nUser: Why?\n\nBot: It has a deadline.",
    );
    expect(prompt.endsWith("</earlier_messages>\n\nWhat is left?")).toBe(true);
    expect(prompt.match(/What is left/g)).toHaveLength(1);
    expect(dividers(task.id)).toHaveLength(1);
    await turn(2, 20_000, "Only the notes.");

    // Later messages continue the new session, which is small enough to resume cold.
    clock.ahead = 1_000 * minute;
    await client.call("conversations.send", { message: "Thanks" });
    expect(started[3]!.request).toMatchObject({ resumeSessionId: "session-2", prompt: "Thanks" });
    await turn(3, 20_000, "Sure.");
  },
);

test("the user can keep the full context, and a slash command always does", async () => {
  const { client, started, turn, clock } = await setup();
  await client.call("conversations.send", { message: "Hello", provider: "claude" });
  await turn(0, 80_000, "Hi");
  clock.ahead = 600 * minute;
  await client.call("conversations.send", { message: "Go on", context: "full" });
  expect(started[1]!.request).toMatchObject({ resumeSessionId: "session", prompt: "Go on" });
  await turn(1, 80_000, "Done");
  await client.call("conversations.send", { message: "/review" });
  expect(started[2]!.request).toMatchObject({ resumeSessionId: "session", prompt: "/review" });
  await turn(2, 80_000, "Done");
});

test("a new topic starts a new session while the cache is warm", async () => {
  const { client, started, turn, dividers } = await setup();
  const { task } = await client.call("conversations.send", { message: "Hello", provider: "codex" });
  await turn(0, 20_000, "Hi");
  await client.call("conversations.send", { message: "Something else", context: "new" });
  expect(started[1]!.request.resumeSessionId).toBeUndefined();
  expect(started[1]!.request.prompt).toContain("Bot: Hi");
  expect(dividers(task.id)).toEqual(["New topic"]);
  await turn(1, 20_000, "Sure");
});

test("a provider without cache timings keeps its session, and gets no replayed history", async () => {
  const { client, started, turn, clock } = await setup();
  await client.call("conversations.send", { message: "Hello", provider: "antigravity" });
  await turn(0, 80_000, "Hi");
  clock.ahead = 6_000 * minute;
  await client.call("conversations.send", { message: "Again" });
  expect(started[1]!.request.resumeSessionId).toBe("session");
  await turn(1, 80_000, "Hi");
  await client.call("conversations.send", { message: "Other", context: "new" });
  expect(started[2]!.request.prompt).toBe("Other");
  expect(started[2]!.request.resumeSessionId).toBeUndefined();
  await turn(2, 80_000, "Hi");
});

test("a fresh session gets only recent messages, within the limit", async () => {
  const { client, started, turn } = await setup();
  await client.call("conversations.send", { message: "The very first", provider: "claude" });
  for (const index of [0, 1, 2, 3]) {
    await turn(index, 20_000, `Answer ${index} ${"x".repeat(5_000)}`);
    await client.call("conversations.send", {
      message: `Question ${index}`,
      ...(index === 3 && { context: "new" }),
    });
  }
  const { prompt } = started[4]!.request;
  expect(prompt.length).toBeLessThan(handoffLimit + 1_000);
  expect(prompt).toContain("most recent earlier messages");
  expect(prompt).toContain("Bot: Answer 3");
  expect(prompt).toContain("User: Question 2");
  expect(prompt).not.toContain("The very first");
  await turn(4, 20_000, "Done");
});

test("retrying a fresh turn that failed before its session began sends the same prompt", async () => {
  const { client, started, turn, db } = await setup();
  const { task } = await client.call("conversations.send", {
    message: "Hello",
    provider: "claude",
  });
  await turn(0, 80_000, "Hi");
  await client.call("conversations.send", { message: "Next", context: "new" });
  started[1]!.finish({ ok: false, cancelled: false, message: "Could not start" });
  await Promise.resolve();
  db.prepare("UPDATE runs SET session_id = NULL WHERE session_id = 'session-1'").run();
  await client.call("tasks.update", { id: task.id, status: "queued" });
  expect(started[2]!.request.prompt).toBe(started[1]!.request.prompt);
  expect(started[2]!.request.resumeSessionId).toBeUndefined();
  await turn(2, 20_000, "Done");
});
