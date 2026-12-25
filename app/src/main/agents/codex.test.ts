import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";

import { createClient } from "#api";
import { uuidv7 } from "#schema";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { codexAdapter, codexArgs } from "./codex.js";
import type { SessionEvent, SessionRequest } from "./types.js";
import { openDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createExecutionStore } from "../execution/store.js";
import { createDispatcher } from "../execution/dispatcher.js";
import { createTasksService } from "../services/tasks.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createSettingsService } from "../services/settings.js";
import { createProjectsService } from "../services/projects.js";
import { createEventsRepository } from "../repositories/events.js";
import { createHandlers } from "../handlers.js";
import { handleInvoke } from "../ipc/router.js";

let root: string;
let executable: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bottleneck-codex-"));
  executable = join(root, "fixture-codex");
  // A real child with Codex's JSONL protocol; no credentials or billable calls.
  await writeFile(
    executable,
    `#!${process.execPath}
const fs = require('node:fs');
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk; });
process.stdin.on('end', () => {
  if (prompt === 'wait') {
    console.log(JSON.stringify({ type: 'turn.started' }));
    setInterval(() => {}, 1000);
    return;
  }
  if (prompt === 'fail') {
    console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'Please run codex login' } }));
    process.exitCode = 1; return;
  }
  if (prompt === 'incomplete') { console.log('{}'); return; }
  if (prompt === 'zero-exit-failure') {
    console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'Model unavailable' } }));
    return;
  }
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fixture-session' }));
  console.log(JSON.stringify({ type: 'turn.started' }));
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'check', aggregated_output: 'tests passed' } }));
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'result.txt' }] } }));
  fs.writeFileSync('result.txt', JSON.stringify({ prompt, args: process.argv.slice(2), cwd: process.cwd() }));
  const message = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Done ✅' } }) + '\\n';
  const bytes = Buffer.from(message); const split = bytes.indexOf(Buffer.from('✅')) + 1;
  process.stdout.write(bytes.subarray(0, split));
  setTimeout(() => {
    process.stdout.write(bytes.subarray(split));
    // Exercise a final record without a trailing newline.
    process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 7 } }));
  }, 10);
});
`,
    { mode: 0o755 },
  );
});
afterAll(async () => rm(root, { recursive: true, force: true }));

const request = (prompt: string): SessionRequest => ({
  cwd: root,
  executable,
  extraDirectories: [],
  model: null,
  effort: null,
  sandbox: "workspace-write",
  prompt,
});

test("builds argument arrays without a shell, bypass flags, or prompt interpolation", () => {
  const input = {
    ...request("$(touch unsafe) --bad"),
    cwd: "/repo with spaces",
    extraDirectories: ["/extra path"],
    model: "custom-model",
    effort: "high",
  };
  expect(codexArgs(input)).toEqual([
    "--ask-for-approval",
    "never",
    "--sandbox",
    "workspace-write",
    "--cd",
    "/repo with spaces",
    "--add-dir",
    "/extra path",
    "--model",
    "custom-model",
    "-c",
    'model_reasoning_effort="high"',
    "exec",
    "--skip-git-repo-check",
    "--json",
    "--color",
    "never",
    "-",
  ]);
  const readonly = codexArgs({ ...input, sandbox: "read-only" });
  expect(readonly).not.toContain("--add-dir");
  expect(readonly).not.toContain("--dangerously-bypass-approvals-and-sandbox");
});

test("launches a real child, sends the prompt over stdin, and decodes split UTF-8/JSONL", async () => {
  const events: SessionEvent[] = [];
  const session = codexAdapter.start(request("Build this\n$(not a shell command)"), (event) =>
    events.push(event),
  );
  await expect(session.done).resolves.toEqual({ ok: true, cancelled: false, message: "Done ✅" });
  const output = JSON.parse(await readFile(join(root, "result.txt"), "utf8")) as {
    prompt: string;
    args: string[];
    cwd: string;
  };
  expect(output.prompt).toBe("Build this\n$(not a shell command)");
  expect(output.args.at(-1)).toBe("-");
  expect(events.find((event) => event.sessionId)).toMatchObject({ sessionId: "fixture-session" });
  expect(events.find((event) => event.tokens)).toMatchObject({
    tokens: { input: 10, output: 7, total: 17 },
  });
  expect(events.find((event) => event.kind === "agent.command")?.message).toBe(
    "check\ntests passed",
  );
  expect(events.find((event) => event.kind === "agent.files")?.message).toBe("result.txt");
  session.cancel(); // An exited process cannot be signalled again.
});

test("continues the specified session with only the follow-up over stdin", async () => {
  const sessionId = uuidv7();
  const prompt = "Adjust the previous result.\n$(this is a message, not a command)";
  const input = { ...request(prompt), resumeSessionId: sessionId };
  const args = codexArgs(input);
  expect(args.slice(-3)).toEqual(["resume", sessionId, "-"]);
  expect(args).not.toContain("--last");
  expect(args).not.toContain(prompt);
  expect(args).toContain("workspace-write");
  expect(args).toContain("--json");
  await expect(codexAdapter.start(input, () => {}).done).resolves.toMatchObject({ ok: true });
  const output = JSON.parse(await readFile(join(root, "result.txt"), "utf8"));
  expect(output.prompt).toBe(prompt);
  expect(output.args).toEqual(args);
});

test.each(["fail", "zero-exit-failure", "incomplete"])(
  "reports %s as failure instead of success",
  async (prompt) => {
    const result = await codexAdapter.start(request(prompt), () => {}).done;
    expect(result.ok).toBe(false);
    expect(result.cancelled).toBe(false);
    expect(result.message).toMatch(/login|Model unavailable|without completing/);
  },
);

test("missing executables produce a visible failure", async () => {
  const result = await codexAdapter.start(
    { ...request("unused"), executable: join(root, "missing") },
    () => {},
  ).done;
  expect(result).toMatchObject({ ok: false, cancelled: false });
  expect(result.message).toMatch(/installed/);
});

test("failure to save activity stops the child and remains an error", async () => {
  const result = await codexAdapter.start(request("wait"), () => {
    throw new Error("Database unavailable");
  }).done;
  expect(result).toMatchObject({ ok: false, cancelled: false });
  expect(result.message).toBe("Could not save Codex activity");
});

test("stop waits for the real child's close and is idempotent", async () => {
  const event = vi.fn();
  const session = codexAdapter.start(request("wait"), event);
  await vi.waitFor(() =>
    expect(event).toHaveBeenCalledWith({ kind: "agent.status", message: "Codex is working" }),
  );
  session.cancel();
  session.cancel();
  await expect(session.done).resolves.toMatchObject({ ok: false, cancelled: true });
});

test("empty database → public API → dispatcher → child process → persisted review result", async () => {
  const cwd = join(root, "integration repository");
  await mkdir(cwd);
  execFileSync("git", ["init", "--quiet", cwd], { stdio: "pipe" });
  const db = openDatabase(":memory:");
  migrate(db, migrations);
  const deviceId = uuidv7(),
    tasks = createTasksService(db, deviceId),
    settings = createSettingsService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, settings);
  const dispatcher = createDispatcher(store, codexAdapter);
  const handlers = createHandlers({
    appVersion: "0.0.0",
    projects: createProjectsService(db, deviceId),
    tasks,
    settings,
    events: createEventsRepository(db),
    runs: store.runs,
    replies: createTaskRepliesService(db, deviceId, tasks),
    onTasksChanged: dispatcher.tick,
  });
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (request) => {
      const result = await handleInvoke(handlers, request, true);
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    },
  });
  db.prepare("INSERT INTO cli_executable_device_local VALUES (?, ?, ?, ?)").run(
    deviceId,
    "codex",
    executable,
    Date.now(),
  );
  try {
    dispatcher.start();
    const { project } = await client.call("projects.create", {
      name: "Integration",
      repoPath: cwd,
    });
    const { task } = await client.call("tasks.create", {
      projectId: project.id,
      title: "Implement a change",
      body: "Check the result",
    });
    const queued = await client.call("tasks.update", { id: task.id, status: "queued" });
    expect(queued.task.status).toBe("working");
    await vi.waitFor(() => expect(tasks.get(task.id).status).toBe("pending_approval"));
    const { runs } = await client.call("runs.list", { taskId: task.id });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: "exited",
      exitReason: "completed",
      sessionId: "fixture-session",
      tokens: { total: 17 },
    });
    const { events } = await client.call("events.list", { taskId: task.id });
    expect(events.some((event) => event.message === "Done ✅")).toBe(true);
    expect(events.at(-1)?.kind).toBe("run.exited");
    expect(JSON.parse(await readFile(join(cwd, "result.txt"), "utf8"))).toMatchObject({
      prompt: "Check the result",
    });
    // Exercise repeated replies through the exact public bridge used by task details.
    for (const message of ["Make the output smaller.", "Add one more detail."]) {
      if (message === "Add one more detail.")
        await client.call("tasks.update", { id: task.id, status: "done" });
      const result = await client.call("tasks.respond", { id: task.id, message });
      expect(result.task.status).toBe("working");
      await vi.waitFor(() => expect(tasks.get(task.id).status).toBe("pending_approval"));
      const output = JSON.parse(await readFile(join(cwd, "result.txt"), "utf8"));
      expect(output.prompt).toBe(message);
      expect(output.args.slice(-3)).toEqual(["resume", "fixture-session", "-"]);
      expect(tasks.get(task.id)).toMatchObject({ title: task.title, body: task.body });
    }
    const history = await client.call("events.list", { taskId: task.id });
    expect(
      history.events.filter((event) => event.kind === "user.message").map((event) => event.message),
    ).toEqual(["Make the output smaller.", "Add one more detail."]);
    expect((await client.call("runs.list", { taskId: task.id })).runs).toHaveLength(3);
  } finally {
    await dispatcher.stop();
    db.close();
  }
});
