import { execFileSync } from "node:child_process";
import { resolveFileLink } from "../file-links.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { DiffComparison } from "#api";
import { BOARD_COLUMN_IDS, uuidv7, type BoardLayout, type Epic, type Task } from "#schema";
import { afterAll, expect, test as base, vi } from "vitest";

import { resolveColumn, standardLayout } from "../../shared/board-layout.js";
import type { MergeAnswer } from "../../shared/ipc.js";
import { executionLimitsKey } from "../../shared/execution.js";
import { taskWorktreeKey, worktreeConfigKey } from "../../shared/worktrees.js";
import type { AgentAdapter, SessionRequest, SessionResult } from "../agents/types.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createHandlers } from "../handlers.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createRunsRepository } from "../repositories/runs.js";
import { createBoardService } from "../services/board.js";
import { createEpicsService } from "../services/epics.js";
import { createSettingsService } from "../services/settings.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createTasksService } from "../services/tasks.js";
import { commitInstruction, nextCommitInstruction } from "./commit-message.js";
import { createDispatcher } from "./dispatcher.js";
import { createExecutionStore } from "./store.js";
import { createTaskDiffs } from "./task-diffs.js";
import { createWorkspaces, type MergeApproval } from "./workspaces.js";

// Each test has its own repository and database, so the slow Git work can overlap.
const test = base.concurrent;
vi.setConfig({ testTimeout: 30_000 });
const cleanups: (() => void | Promise<void>)[] = [];
afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const success = { ok: true, cancelled: false, message: "Implemented" };
const wait = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 15 });

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function setup({
  config = {},
  subfolder = "",
  repo: withRepo = true,
  confirmMerge,
}: {
  config?: Record<string, unknown>;
  subfolder?: string;
  repo?: boolean;
  confirmMerge?: (details: MergeApproval) => Promise<MergeAnswer | null>;
} = {}) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "bottleneck-worktrees-")));
  const repo = join(parent, "repo");
  const folder = join(repo, subfolder);
  const root = join(parent, "worktrees");
  mkdirSync(folder, { recursive: true });
  if (withRepo) {
    git(repo, "init", "--quiet", "-b", "develop");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");
    writeFileSync(join(repo, ".gitignore"), ".env\nnode_modules\n");
    writeFileSync(join(folder, "a.txt"), "one\ntwo\nthree\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "Initial");
  }
  const db = openDatabase(":memory:");
  migrate(db, migrations);
  const deviceId = uuidv7();
  const timestamp = Date.now();
  const projectId = uuidv7();
  createProjectsRepository(db).insert(
    {
      id: projectId,
      name: "My Repo",
      defaultBranch: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
      deviceId,
    },
    {
      projectId,
      deviceId,
      repoPath: folder,
      extraDirectoryPaths: [],
      updatedAt: timestamp,
    },
  );
  const settings = createSettingsService(db, deviceId);
  settings.update({
    scope: "project",
    projectId,
    key: worktreeConfigKey,
    value: { enabled: true, ...config } as never,
  });
  settings.update({
    scope: "app",
    projectId: null,
    key: executionLimitsKey,
    value: { global: 8, perProject: 8 },
  });
  const app = start(db, deviceId, root, confirmMerge);
  cleanups.push(async () => {
    rmSync(parent, { recursive: true, force: true, maxRetries: 5 });
  });
  cleanups.push(() => db.close());
  cleanups.push(() => app.stop());
  return { ...app, db, deviceId, settings, projectId, repo, folder, root, parent };
}

/** One launch of the app over a database; restarting makes a second one. */
function start(
  db: Database,
  deviceId: string,
  root: string,
  confirmMerge: (details: MergeApproval) => Promise<MergeAnswer | null> = async ({ message }) => ({
    message,
  }),
) {
  const tasks = createTasksService(db, deviceId);
  const settings = createSettingsService(db, deviceId);
  const replies = createTaskRepliesService(db, deviceId, tasks);
  const report = vi.fn();
  const sessions: {
    request: SessionRequest;
    finish: (result?: Partial<SessionResult>) => void;
    finished: boolean;
  }[] = [];
  const adapter: AgentAdapter = {
    start(request) {
      let resolve!: (result: SessionResult) => void;
      const done = new Promise<SessionResult>((accept) => (resolve = accept));
      const session = {
        request,
        finished: false,
        finish(result: Partial<SessionResult> = {}) {
          session.finished = true;
          resolve({ ...success, ...result });
        },
      };
      sessions.push(session);
      return { done, cancel: () => session.finish({ ok: false, cancelled: true }) };
    },
  };
  const store = createExecutionStore(db, deviceId, tasks, settings);
  const epics = createEpicsService(db, deviceId, tasks);
  const workspaces = createWorkspaces({
    db,
    deviceId,
    tasks,
    settings,
    replies,
    root,
    onChange: () => dispatcher.tick(),
    report,
  });
  const dispatcher = createDispatcher(store, adapter, report, undefined, workspaces);
  const events = createEventsRepository(db);
  const handlers = createHandlers({
    appVersion: "0.0.0",
    projects: createProjectsRepository(db) as never,
    tasks,
    settings,
    events,
    runs: store.runs,
    replies,
    workspaces,
    board: createBoardService(db, deviceId, settings, tasks, replies),
    epics,
    confirmMerge,
    onTasksChanged: dispatcher.tick,
  });
  const app = {
    tasks,
    replies,
    store,
    workspaces,
    diffs: createTaskDiffs(workspaces),
    dispatcher,
    handlers,
    sessions,
    report,
    stop: async () => {
      for (const session of sessions) if (!session.finished) session.finish();
      await dispatcher.stop();
    },
    events: (id: string, kind: string) =>
      events.list({ taskId: id, limit: 500 }).filter((event) => event.kind === kind),
    messages: (id: string, kind?: string) =>
      events
        .list({ taskId: id, limit: 500 })
        .filter((event) => !kind || event.kind === kind)
        .map((event) => event.message),
    queue(projectId: string, title = "Fix the login") {
      const task = tasks.create({ projectId, title, body: "" });
      tasks.update({ id: task.id, status: "queued" });
      dispatcher.tick();
      return task;
    },
    epic: (projectId: string, title = "Checkout") =>
      epics.create({ projectId, title, body: "" }).epic,
    join: (task: Task, epicId: string | null) =>
      handlers["epics.setTask"]!({ taskId: task.id, epicId }),
    /** Queues a new task that is already in an epic. */
    queueIn(epic: Epic, title = "Fix the login") {
      const { task } = epics.addTask({ id: epic.id, title, body: "" });
      tasks.update({ id: task.id, status: "queued" });
      dispatcher.tick();
      return task;
    },
    target: (task: Task) => workspaces.state(task.id).targetBranch,
    async session(count: number) {
      await wait(() => expect(sessions).toHaveLength(count));
      return sessions[count - 1]!;
    },
    /** Finishes the newest turn and waits until it is saved. */
    async finish(task: Task, status = "pending_approval") {
      sessions.at(-1)!.finish();
      await wait(() => expect(tasks.get(task.id).status).toBe(status));
    },
    async settled(id: string) {
      await wait(() => expect(workspaces.busy(id)).toBe(false));
      return workspaces.state(id);
    },
    /** Waits for a merge whose changes are now in review for the user to verify. */
    async landed(id: string) {
      expect(await app.settled(id)).toMatchObject({ phase: "merged", error: null });
      expect(tasks.get(id).status).toBe("pending_approval");
    },
  };
  return app;
}

const log = (cwd: string, ref = "HEAD") => git(cwd, "log", "--format=%s", ref).split("\n");

test("runs a task in its own worktree, commits each turn, and squashes it into its target", async () => {
  const f = setup();
  writeFileSync(join(f.repo, "unsaved.txt"), "mine\n");
  const task = f.queue(f.projectId);
  expect(f.workspaces.state(task.id)).toMatchObject({ worktree: true, phase: "preparing" });
  expect(f.dispatcher.isIdle()).toBe(false);
  const first = await f.session(1);
  const { cwd } = first.request;
  const branch = `bottleneck/fix-the-login-${task.id.slice(-8)}`;
  expect(cwd).toBe(
    join(f.root, `my-repo-${f.projectId.slice(-6)}`, `fix-the-login-${task.id.slice(-8)}`, "repo"),
  );
  expect(f.messages(task.id, "workspace.created")).toEqual([
    `Created ${branch} from develop. 1 uncommitted change in the project folder is not included.`,
  ]);
  expect(existsSync(join(cwd, "unsaved.txt"))).toBe(false);

  writeFileSync(join(cwd, "b.txt"), "new\n");
  await f.finish(task);
  expect(log(cwd)).toEqual(["Fix the login", "Initial"]);
  expect(f.workspaces.state(task.id)).toEqual({
    taskId: task.id,
    worktree: true,
    directories: [
      { directory: null, branch, targetBranch: "develop", merged: false, unmerged: true },
    ],
    branch,
    targetBranch: "develop",
    phase: "ready",
    unmerged: true,
    error: null,
    failedCheck: null,
  });

  await f.handlers["tasks.respond"]!({ id: task.id, message: "Also update a.txt" });
  const second = await f.session(2);
  expect(second.request.cwd).toBe(cwd);
  writeFileSync(join(cwd, "a.txt"), "one\n2\nthree\n");
  await f.finish(task);
  expect(log(cwd)).toEqual(["Also update a.txt", "Fix the login", "Initial"]);

  // A turn that only answers a question adds no commit.
  await f.handlers["tasks.respond"]!({ id: task.id, message: "Why?" });
  await f.session(3);
  await f.finish(task);
  expect(log(cwd)).toHaveLength(3);
  expect(log(f.repo)).toEqual(["Initial"]);

  const merging = await f.handlers["tasks.merge"]!({ id: task.id });
  expect(merging.phase).toBe("merging");
  await f.landed(task.id);
  expect(await f.settled(task.id)).toMatchObject({ phase: "merged", unmerged: false, error: null });
  expect(log(f.repo)).toEqual(["Fix the login", "Initial"]);
  expect(git(f.repo, "log", "-1", "--format=%P").split(" ")).toHaveLength(1);
  // The project folder has the result, and its own uncommitted file is untouched.
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("one\n2\nthree\n");
  expect(readFileSync(join(f.repo, "b.txt"), "utf8")).toBe("new\n");
  expect(git(f.repo, "status", "--porcelain")).toBe("?? unsaved.txt");
  expect(existsSync(cwd)).toBe(false);
  expect(git(f.repo, "branch", "--list", "bottleneck/*")).toBe("");
  expect(f.report).not.toHaveBeenCalled();
});

test.each(["pending_approval", "draft"])("merges from %s after conflicts", async (status) => {
  const asked: (string[] | null)[] = [];
  const f = setup({
    confirmMerge: async ({ message, conflicts }) => {
      asked.push(conflicts);
      return { message };
    },
  });
  const one = f.queue(f.projectId, "Task one");
  await f.session(1);
  const two = f.queue(f.projectId, "Task two");
  await f.session(2);
  const [first, second] = f.sessions.map(({ request }) => request.cwd) as [string, string];
  expect(first).not.toBe(second);
  writeFileSync(join(first, "a.txt"), "one\nfrom one\nthree\n");
  writeFileSync(join(second, "a.txt"), "one\nfrom two\nthree\n");
  for (const session of f.sessions) session.finish();
  await wait(() => {
    for (const task of [one, two]) expect(f.tasks.get(task.id).status).toBe("pending_approval");
  });

  f.workspaces.merge(one.id);
  await f.landed(one.id);
  // A test merge finds the conflict without touching the worktree.
  expect((await f.workspaces.changes(two.id)).conflicts).toEqual(["a.txt"]);
  expect(git(second, "status", "--porcelain")).toBe("");
  // Without the user's consent, the merge is undone instead of starting an agent turn.
  f.workspaces.merge(two.id);
  expect((await f.settled(two.id)).error).toMatch(/now conflicts in 1 file\. Merge again/);
  expect(f.sessions).toHaveLength(2);
  expect(existsSync(join(git(second, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"))).toBe(
    false,
  );
  expect(readFileSync(join(second, "a.txt"), "utf8")).toBe("one\nfrom two\nthree\n");
  // Approving the dialog that listed the conflict sends it to the agent.
  await f.handlers["tasks.merge"]!({ id: two.id });
  expect(asked).toEqual([["a.txt"]]);
  const fix = await f.session(3);
  expect(fix.request.cwd).toBe(second);
  expect(fix.request.prompt).toContain("- a.txt");
  expect(f.workspaces.state(two.id).error).toMatch(/conflicts in 1 file/);
  expect(log(f.repo)).toEqual(["Task one", "Initial"]);

  // Leaving markers behind must not look finished.
  await f.finish(two, "needs_input");
  expect(f.messages(two.id, "run.exited").at(-1)).toMatch(/unresolved Git conflicts.*a\.txt/);
  f.workspaces.merge(two.id);
  expect((await f.settled(two.id)).error).toMatch(/now conflicts in 1 file\. Merge again/);
  expect(f.tasks.get(two.id).status).toBe("needs_input");
  expect(log(f.repo)).toEqual(["Task one", "Initial"]);

  await f.handlers["tasks.respond"]!({ id: two.id, message: "Finish it" });
  const retry = await f.session(4);
  writeFileSync(join(second, "a.txt"), "one\nfrom one and two\nthree\n");
  retry.finish(status === "draft" ? { ok: false, cancelled: true } : {});
  await wait(() => expect(f.tasks.get(two.id).status).toBe(status));
  expect(f.workspaces.state(two.id).error).toBeNull();
  await f.handlers["tasks.merge"]!({ id: two.id });
  await f.landed(two.id);
  expect(log(f.repo)).toEqual(["Task two", "Task one", "Initial"]);
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("one\nfrom one and two\nthree\n");
});

test("copies ignored files and runs setup before the agent starts", async () => {
  const confirmMerge = vi.fn(async () => null);
  const f = setup({
    confirmMerge,
    config: {
      copyFiles: [".env", ".env.local"],
      setupCommand: 'cat .env > node_modules && echo "$BOTTLENECK_PROJECT_PATH" >> node_modules',
      checkCommand: "exit 1",
    },
  });
  writeFileSync(join(f.repo, ".env"), "SECRET=1\n");
  const task = f.queue(f.projectId);
  const { request } = await f.session(1);
  expect(readFileSync(join(request.cwd, "node_modules"), "utf8")).toBe(`SECRET=1\n${f.repo}\n`);
  expect(f.messages(task.id, "workspace.files_missing")[0]).toContain(".env.local");
  await f.finish(task);
  expect(log(request.cwd)).toEqual(["Initial"]);
  expect(f.workspaces.state(task.id).unmerged).toBe(false);
  // The project can move ahead while the task is in review.
  writeFileSync(join(f.repo, "new.txt"), "from develop\n");
  git(f.repo, "add", "new.txt");
  git(f.repo, "commit", "--quiet", "-m", "Advance develop");
  await f.handlers["tasks.merge"]!({ id: task.id });
  expect(await f.settled(task.id)).toMatchObject({ phase: "merged", error: null });
  expect(f.tasks.get(task.id).status).toBe("done");
  expect(confirmMerge).not.toHaveBeenCalled();
  expect(existsSync(request.cwd)).toBe(false);
  expect(log(f.repo)).toEqual(["Advance develop", "Initial"]);
  // Finishing a task without changes isn't a merge, so activity shows only that it is done.
  expect(f.messages(task.id, "workspace.merged")).toEqual([]);
  expect(f.messages(task.id).at(-1)).toBe("Moved to done");
});

test("an actual merge that has nothing to land says so", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  await f.session(1);
  await f.finish(task);
  f.workspaces.merge(task.id);
  expect(await f.settled(task.id)).toMatchObject({ phase: "merged", error: null });
  expect(f.tasks.get(task.id).status).toBe("done");
  expect(f.messages(task.id, "workspace.merged")).toEqual(["Nothing to merge into develop"]);
});

test("a merge button lands the task's changes, then moves it to the button's column", async () => {
  const f = setup();
  const move = (id: string, columnId: string) =>
    f.handlers["tasks.move"]!({ id, columnId, action: "merge" });
  const review = async (file: string) => {
    const task = f.queue(f.projectId, `Add ${file}`);
    const { cwd } = (await f.session(f.sessions.length + 1)).request;
    writeFileSync(join(cwd, file), "new\n");
    await f.finish(task);
    return { task, cwd };
  };
  const parked = await review("parked.txt");
  await move(parked.task.id, BOARD_COLUMN_IDS.needsInput);
  await f.landed(parked.task.id);
  expect(f.tasks.get(parked.task.id).placement).toEqual({
    columnId: BOARD_COLUMN_IDS.needsInput,
    status: "pending_approval",
  });

  const shipped = await review("shipped.txt");
  await move(shipped.task.id, BOARD_COLUMN_IDS.done);
  expect(await f.settled(shipped.task.id)).toMatchObject({ phase: "merged", error: null });
  expect(f.tasks.get(shipped.task.id).status).toBe("done");
  expect(existsSync(shipped.cwd)).toBe(false);
  expect(log(f.repo)).toEqual(["Add shipped.txt", "Add parked.txt", "Initial"]);

  // A merge that doesn't land leaves the task where it was.
  const stuck = await review("stuck.txt");
  writeFileSync(join(f.repo, "stuck.txt"), "in the way\n");
  await move(stuck.task.id, BOARD_COLUMN_IDS.done);
  expect((await f.settled(stuck.task.id)).error).not.toBeNull();
  expect(f.tasks.get(stuck.task.id).status).toBe("pending_approval");
});

test("marking a task done never merges, and keeps work until the user gives it up", async () => {
  const confirmMerge = vi.fn(async () => null);
  const f = setup({ confirmMerge });
  const done = (id: string, discardUnmerged?: boolean) =>
    f.handlers["tasks.move"]!({
      id,
      columnId: BOARD_COLUMN_IDS.done,
      ...(discardUnmerged && { discardUnmerged }),
    });
  const clean = f.queue(f.projectId);
  const first = (await f.session(1)).request.cwd;
  await f.finish(clean);
  // Edits made after the last turn aren't saved, so only the worktree shows them.
  writeFileSync(join(first, "late.txt"), "by hand\n");
  expect(f.workspaces.state(clean.id).unmerged).toBe(false);
  await expect(done(clean.id)).rejects.toThrow("unmerged changes");
  expect(existsSync(join(first, "late.txt"))).toBe(true);
  rmSync(join(first, "late.txt"));
  await done(clean.id);
  expect(f.tasks.get(clean.id).status).toBe("done");
  expect(await f.settled(clean.id)).toMatchObject({ phase: "merged", error: null });
  expect(f.messages(clean.id, "workspace.discarded")).toEqual([]);

  const changed = f.queue(f.projectId);
  const second = (await f.session(2)).request.cwd;
  writeFileSync(join(second, "b.txt"), "new\n");
  await f.finish(changed);
  await expect(done(changed.id)).rejects.toThrow("unmerged changes");
  expect(f.tasks.get(changed.id).status).toBe("pending_approval");
  await done(changed.id, true);
  expect(f.tasks.get(changed.id).status).toBe("done");
  await wait(() => expect(existsSync(second)).toBe(false));
  expect(log(f.repo)).toEqual(["Initial"]);
  expect(confirmMerge).not.toHaveBeenCalled();
});

test("copied paths stay unstaged when the task updates the ignore rules", async () => {
  const f = setup({ config: { copyFiles: ["node_modules"] } });
  mkdirSync(join(f.repo, "node_modules"));
  writeFileSync(join(f.repo, "node_modules", "cached.txt"), "local cache");
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, ".gitignore"), ".env\n");
  writeFileSync(join(cwd, "result.txt"), "result");
  await f.finish(task);
  expect(git(cwd, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD")).toBe(
    ".gitignore\nresult.txt",
  );
});

test("setup requires a copied path to be ignored by the worktree", async () => {
  const f = setup({ config: { copyFiles: ["local-cache"] } });
  writeFileSync(join(f.repo, ".gitignore"), "local-cache\n");
  writeFileSync(join(f.repo, "local-cache"), "temporary output");
  const task = f.queue(f.projectId);
  await wait(() => expect(f.tasks.get(task.id).status).toBe("needs_input"));
  expect(f.messages(task.id, "run.start_failed")[0]).toContain("local-cache is not ignored by Git");
  expect(f.sessions).toHaveLength(0);
});

test("automatic previews skip configured merge drivers and still return counts", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, ".gitattributes"), "a.txt merge=preview-test\n");
  writeFileSync(join(cwd, "a.txt"), "task\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "a.txt"), "target\n");
  git(f.repo, "commit", "-qam", "Change target");
  git(f.repo, "config", "merge.preview-test.driver", "echo ran > driver-log && exit 1");
  expect(await f.workspaces.changes(task.id)).toMatchObject({ conflicts: null, additions: 2 });
  expect(existsSync(join(cwd, "driver-log"))).toBe(false);
});

test("retargeting clears a failed check and prevents a stale agent fix", async () => {
  const f = setup({ config: { checkCommand: "exit 1" } });
  git(f.repo, "branch", "release");
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "new\n");
  await f.finish(task);
  f.workspaces.merge(task.id);
  expect((await f.settled(task.id)).failedCheck).not.toBeNull();
  await f.workspaces.setBranch(task.id, "release");
  expect(f.workspaces.state(task.id)).toMatchObject({
    failedCheck: null,
    error: null,
    targetBranch: "release",
  });
  expect(() => f.workspaces.resolveCheck(task.id, "fix")).toThrow(/no failed check/);
});

test("an unchanged modify/delete conflict still needs a resolution", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "updated by task\n");
  await f.finish(task);
  git(f.repo, "rm", "--quiet", "a.txt");
  git(f.repo, "commit", "--quiet", "-m", "Remove a.txt");
  expect((await f.workspaces.changes(task.id)).conflicts).toEqual(["a.txt"]);
  f.workspaces.merge(task.id, { resolveConflicts: true });
  await f.session(2);
  await f.finish(task, "needs_input");
  expect(git(cwd, "diff", "--name-only", "--diff-filter=U")).toBe("a.txt");
  expect(f.messages(task.id, "run.exited").at(-1)).toMatch(/unresolved Git conflicts.*a\.txt/);
});

test("a turn whose changes cannot be saved needs attention", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  git(cwd, "switch", "--quiet", "--detach");
  writeFileSync(join(cwd, "result.txt"), "unfinished\n");
  await f.finish(task, "needs_input");
  expect(f.messages(task.id, "workspace.save_failed")[0]).toContain("Could not save this turn");
  expect(readFileSync(join(cwd, "result.txt"), "utf8")).toBe("unfinished\n");
});

test("setup preserves an existing branch with the generated name", async () => {
  const f = setup();
  const task = f.tasks.create({ projectId: f.projectId, title: "Collision", body: "" });
  const branch = `bottleneck/collision-${task.id.slice(-8)}`;
  git(f.repo, "branch", branch);
  f.tasks.update({ id: task.id, status: "queued" });
  f.dispatcher.tick();
  await wait(() => expect(f.tasks.get(task.id).status).toBe("needs_input"));
  expect(git(f.repo, "branch", "--list", "--format=%(refname:short)", branch)).toBe(branch);
  expect(f.messages(task.id, "run.start_failed")[0]).toContain("worktree branch already exists");
});

test.each(["plain folder", "new Git worktree"])(
  "cleanup preserves a %s at a task's old path",
  async (replacement) => {
    const f = setup();
    const task = f.queue(f.projectId);
    const { cwd } = (await f.session(1)).request;
    await f.finish(task);
    if (replacement === "new Git worktree") {
      const { branch } = f.workspaces.state(task.id);
      git(f.repo, "worktree", "remove", cwd);
      git(f.repo, "worktree", "add", "--quiet", cwd, branch!);
    } else {
      git(f.repo, "worktree", "move", cwd, join(f.root, "manually-moved"));
      mkdirSync(cwd);
    }
    writeFileSync(join(cwd, "keep.txt"), "other files");
    f.db.prepare("UPDATE tasks SET deleted_at = ? WHERE id = ?").run(Date.now(), task.id);
    await f.workspaces.sweep();
    expect(f.report).toHaveBeenCalled();
    expect(readFileSync(join(cwd, "keep.txt"), "utf8")).toBe("other files");
  },
);

test("the merge operation waits for approval and preserves review if declined", async () => {
  const confirmMerge = vi.fn(async () => null);
  const f = setup({ confirmMerge, config: { checkCommand: "echo Checking" } });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "result.txt"), "result");
  await f.finish(task);
  const workspace = await f.handlers["tasks.merge"]!({ id: task.id });
  expect(confirmMerge).toHaveBeenCalledWith(
    expect.objectContaining({
      target: "develop",
      checkCommand: "echo Checking",
    }),
  );
  expect(workspace.phase).toBe("ready");
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  expect(log(f.repo)).toEqual(["Initial"]);
});

test("an uncommitted binary file still requires merge approval when the line counts are zero", async () => {
  const confirmMerge = vi.fn(async () => null);
  const f = setup({ confirmMerge });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  await f.finish(task);
  writeFileSync(join(cwd, "result.bin"), Buffer.from([0, 1, 2]));

  expect(await f.workspaces.changes(task.id)).toMatchObject({ additions: 0, deletions: 0 });
  expect(f.workspaces.state(task.id).unmerged).toBe(false);
  expect(await f.handlers["tasks.merge"]!({ id: task.id })).toMatchObject({ phase: "ready" });
  expect(confirmMerge).toHaveBeenCalledOnce();
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  expect(readFileSync(join(cwd, "result.bin"))).toEqual(Buffer.from([0, 1, 2]));
  expect(log(cwd)).toEqual(["Initial"]);
});

test("a project can request Conventional Commits for its worktree turns", async () => {
  const f = setup({ config: { conventionalCommits: true } });
  f.queue(f.projectId, "Add search");
  expect((await f.session(1)).request.prompt).toContain("Use a Conventional Commits subject");
  f.sessions.at(-1)!.finish(success);
});

test("a project can name task branches conventionally, which stay out of the pickers", async () => {
  const f = setup({ config: { conventionalBranches: true } });
  const task = f.queue(f.projectId, "Fix the login");
  await f.session(1);
  const branch = `bugfix/fix-the-login-${task.id.slice(-8)}`;
  expect(git(f.repo, "branch", "--list", "bugfix/*", "--format=%(refname:short)")).toBe(branch);
  expect((await f.workspaces.branches(task.id)).branches).toEqual(["develop"]);
  const options = await f.handlers["projects.diffOptions"]!({ id: f.projectId });
  expect(options).toMatchObject({ branches: ["develop"] });
  const epic = f.epic(f.projectId);
  await expect(f.workspaces.setEpicBranch(epic.id, branch)).rejects.toThrow(/task's own branch/);
  await f.finish(task);
});

test("the agent names the merge, and only its own line is hidden from activity", async () => {
  const asked: string[] = [];
  const f = setup({
    confirmMerge: async ({ message }) => {
      asked.push(message);
      return { message };
    },
  });
  const task = f.queue(f.projectId, "Lets fix the login");
  const { request } = await f.session(1);
  expect(request.prompt).toBe(
    `Lets fix the login\n\n${commitInstruction} Use a plain imperative subject without a Conventional Commits prefix.`,
  );
  expect(f.events(task.id, "run.started")[0]?.data["prompt"]).toBe("Lets fix the login");
  writeFileSync(join(request.cwd, "b.txt"), "new\n");
  const reply = "Sessions now renew.\n\nCommit: Renew expired sessions";
  f.store.event(f.store.active()[0]!.id, {
    kind: "agent.message",
    message: reply,
    sessionId: "session",
  });
  f.sessions.at(-1)!.finish({ message: reply });
  await wait(() => expect(f.tasks.get(task.id).status).toBe("pending_approval"));
  expect(f.messages(task.id, "agent.message")).toEqual(["Sessions now renew."]);
  expect(f.messages(task.id, "run.exited")).toEqual(["Sessions now renew."]);

  // A later turn that names nothing keeps the last name.
  await f.handlers["tasks.respond"]!({ id: task.id, message: "Why?" });
  expect((await f.session(2)).request.prompt).toBe(
    `Why?\n\n${commitInstruction} Use a plain imperative subject without a Conventional Commits prefix.`,
  );
  await f.finish(task);
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(log(f.repo)).toEqual(["Renew expired sessions", "Initial"]);

  // The next worktree has different changes, so it does not reuse that name.
  await f.handlers["tasks.respond"]!({ id: task.id, message: "/review" });
  const third = await f.session(3);
  expect(third.request.prompt).toBe("/review");
  writeFileSync(join(third.request.cwd, "c.txt"), "new\n");
  await f.finish(task);
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(asked).toEqual(["Renew expired sessions", "Fix the login"]);

  // After a merge, the agent is asked to name only what changed since.
  await f.handlers["tasks.respond"]!({ id: task.id, message: "Add a test" });
  const fourth = await f.session(4);
  expect(fourth.request.prompt).toBe(
    `Add a test\n\n${nextCommitInstruction} Use a plain imperative subject without a Conventional Commits prefix.`,
  );
  writeFileSync(join(fourth.request.cwd, "d.txt"), "new\n");
  f.sessions.at(-1)!.finish({ message: "Added.\n\nCommit: Test session renewal" });
  await wait(() => expect(f.tasks.get(task.id).status).toBe("pending_approval"));
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(log(f.repo)[0]).toBe("Test session renewal");
});

test("an edited commit message is used, and suggested again after a failed check", async () => {
  const asked: string[] = [];
  const answers = ["  ", " My own\n words ", null];
  const f = setup({
    config: { checkCommand: "test -f fixed.txt" },
    confirmMerge: async ({ message }) => {
      asked.push(message);
      const answer = answers.length > 0 ? answers.shift()! : message;
      return answer === null ? null : { message: answer };
    },
  });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "new\n");
  await f.finish(task);
  const merge = async () => f.handlers["tasks.merge"]!({ id: task.id });
  await expect(merge()).rejects.toThrow(/Enter a commit message/);
  await merge();
  await f.settled(task.id);
  await f.handlers["tasks.resolveCheck"]!({ id: task.id, action: "fix" });
  await f.session(2);
  writeFileSync(join(cwd, "fixed.txt"), "");
  f.sessions.at(-1)!.finish({ message: "Fixed.\nCommit: Add b" });
  await wait(() => expect(f.tasks.get(task.id).status).toBe("pending_approval"));
  expect((await merge()).phase).toBe("ready");
  expect(log(f.repo)).toEqual(["Initial"]);
  await merge();
  await f.landed(task.id);
  expect(asked).toEqual(["Fix the login", "Fix the login", "My own words", "My own words"]);
  expect(log(f.repo)).toEqual(["My own words", "Initial"]);
});

test("a task in the project folder is not asked for a commit message", async () => {
  const f = setup({ config: { enabled: false } });
  f.queue(f.projectId);
  expect((await f.session(1)).request.prompt).toBe("Fix the login");
});

test("a failed setup stops the task with its output and leaves nothing behind", async () => {
  const f = setup({ config: { setupCommand: "echo permission denied; exit 3" } });
  const task = f.queue(f.projectId);
  await wait(() => expect(f.tasks.get(task.id).status).toBe("needs_input"));
  expect(f.tasks.get(task.id).needsInputReason).toBe("question");
  expect(f.messages(task.id, "run.start_failed")[0]).toMatch(/Setup failed.*permission denied/s);
  expect(f.sessions).toHaveLength(0);
  expect(git(f.repo, "worktree", "list").split("\n")).toHaveLength(1);
  expect(git(f.repo, "branch", "--list", "bottleneck/*")).toBe("");
});

test.each([
  ["../outside", /inside the project/],
  ["a.txt", /not ignored by Git/],
])("refuses to copy %s", async (path, message) => {
  const f = setup({ config: { copyFiles: [path] } });
  writeFileSync(join(f.parent, "outside"), "private");
  const task = f.queue(f.projectId);
  await wait(() => expect(f.tasks.get(task.id).status).toBe("needs_input"));
  expect(f.messages(task.id, "run.start_failed")[0]).toMatch(message);
});

test("setup holds an execution slot, and stopping the task cancels it", async () => {
  const f = setup({ config: { setupCommand: "sleep 30" } });
  f.settings.update({
    scope: "app",
    projectId: null,
    key: executionLimitsKey,
    value: { global: 8, perProject: 1 },
  });
  const task = f.queue(f.projectId);
  const waiting = f.queue(f.projectId, "Second");
  await wait(() => expect(f.messages(task.id, "workspace.setup")).toHaveLength(1));
  expect(f.workspaces.busy(waiting.id)).toBe(false);
  await f.handlers["tasks.update"]!({ id: waiting.id, status: "draft" });
  await f.handlers["tasks.update"]!({ id: task.id, status: "draft" });
  await f.settled(task.id);
  expect(f.tasks.get(task.id).status).toBe("draft");
  expect(f.messages(task.id, "run.start_failed")).toEqual([]);
  expect(git(f.repo, "branch", "--list", "bottleneck/*")).toBe("");
});

test("a failing check waits for the user to choose a fix, and a passing one merges", async () => {
  const command = "test -f ok || { echo missing ok; exit 1; }";
  const f = setup({ config: { checkCommand: command } });
  const resolve = (action: "fix" | "dismiss") =>
    f.handlers["tasks.resolveCheck"]!({ id: task.id, action });
  const task = f.queue(f.projectId);
  const { request } = await f.session(1);
  writeFileSync(join(request.cwd, "b.txt"), "b\n");
  await f.finish(task);
  f.workspaces.merge(task.id);
  // No agent turn starts until the user asks for one.
  const failed = { command, output: expect.stringContaining("missing ok") };
  expect(await f.settled(task.id)).toMatchObject({
    error: "The check failed after merging develop.",
    failedCheck: failed,
  });
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  expect(f.sessions).toHaveLength(1);
  expect(log(f.repo)).toEqual(["Initial"]);
  expect(resolve("dismiss")).toMatchObject({ error: null, failedCheck: null });
  expect(() => resolve("fix")).toThrow(/no failed check/);
  expect(f.sessions).toHaveLength(1);

  f.workspaces.merge(task.id);
  expect(await f.settled(task.id)).toMatchObject({ failedCheck: failed });
  expect(resolve("fix")).toMatchObject({ error: expect.stringMatching(/agent is fixing/) });
  const fix = await f.session(2);
  expect(fix.request.prompt).toContain("missing ok");
  expect(f.workspaces.state(task.id).failedCheck).toBeNull();
  expect(log(f.repo)).toEqual(["Initial"]);
  writeFileSync(join(request.cwd, "ok"), "");
  await f.finish(task);
  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(log(f.repo)).toEqual(["Fix the login", "Initial"]);
});

test("a target that moves during the check is merged again before landing", async () => {
  const f = setup({
    config: { checkCommand: 'echo run >> "$BOTTLENECK_PROJECT_PATH/../checks"; sleep 1' },
  });
  const task = f.queue(f.projectId);
  const { request } = await f.session(1);
  writeFileSync(join(request.cwd, "b.txt"), "b\n");
  await f.finish(task);
  f.workspaces.merge(task.id);
  await wait(() => expect(existsSync(join(f.parent, "checks"))).toBe(true));
  git(f.repo, "commit", "--quiet", "--allow-empty", "-m", "Mine");
  writeFileSync(join(f.repo, "c.txt"), "c\n");
  git(f.repo, "add", "c.txt");
  git(f.repo, "commit", "--quiet", "-m", "Mine too");
  await f.landed(task.id);
  expect(log(f.repo)).toEqual(["Fix the login", "Mine too", "Mine", "Initial"]);
  expect(existsSync(join(f.repo, "c.txt"))).toBe(true);
  expect(readFileSync(join(f.parent, "checks"), "utf8")).toBe("run\nrun\n");
});

test("merges into a target that isn't checked out, without touching the project folder", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { request } = await f.session(1);
  writeFileSync(join(request.cwd, "b.txt"), "b\n");
  await f.finish(task);
  git(f.repo, "checkout", "--quiet", "-b", "other");
  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(log(f.repo, "develop")).toEqual(["Fix the login", "Initial"]);
  expect(log(f.repo)).toEqual(["Initial"]);
  expect(existsSync(join(f.repo, "b.txt"))).toBe(false);
});

test("never overwrites uncommitted edits in the project folder", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { request } = await f.session(1);
  writeFileSync(join(request.cwd, "a.txt"), "agent\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "a.txt"), "mine\n");
  f.workspaces.merge(task.id);
  const state = await f.settled(task.id);
  expect(state).toMatchObject({ phase: "ready", unmerged: true });
  expect(state.error).toMatch(/a\.txt has uncommitted edits .* Merge again to choose/);
  expect(f.tasks.get(task.id).status).toBe("pending_approval");
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("mine\n");
  expect(git(f.repo, "status", "--porcelain")).toBe("M a.txt");
  expect(log(f.repo)).toEqual(["Initial"]);

  git(f.repo, "checkout", "--quiet", "--", "a.txt");
  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("agent\n");
});

/** Answers merge dialogs with `edits` while they show uncommitted edits, and records those. */
function choosing(edits: MergeAnswer["edits"]) {
  const shown: MergeApproval["directories"][number]["localEdits"][] = [];
  const confirmMerge = async ({ message, directories }: MergeApproval): Promise<MergeAnswer> => {
    const found = directories.map(({ localEdits }) => localEdits);
    shown.push(...found);
    return { message, ...(edits && found.some(Boolean) && { edits }) };
  };
  return { shown, confirmMerge };
}

test("asks before combining uncommitted edits to other lines of the same file", async () => {
  const { shown, confirmMerge } = choosing("combine");
  const f = setup({ confirmMerge });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "agent\none\ntwo\nthree\n");
  writeFileSync(join(cwd, "b.txt"), "new\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "a.txt"), "one\ntwo\nthree\nmine\n");
  writeFileSync(join(f.repo, ".gitignore"), ".env\nnode_modules\ndist\n");
  // Nobody chose, so nothing lands.
  f.workspaces.merge(task.id);
  expect((await f.settled(task.id)).error).toMatch(/a\.txt has uncommitted edits.*Merge again/);
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("one\ntwo\nthree\nmine\n");
  expect(log(f.repo)).toEqual(["Initial"]);

  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(shown).toEqual([{ files: ["a.txt"], conflict: false }]);
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("agent\none\ntwo\nthree\nmine\n");
  expect(readFileSync(join(f.repo, "b.txt"), "utf8")).toBe("new\n");
  // Only the edits made here are still uncommitted, and none of them were staged.
  expect(git(f.repo, "show", "HEAD:a.txt")).toBe("agent\none\ntwo\nthree");
  expect(git(f.repo, "diff", "--cached", "--name-only")).toBe("");
  expect(git(f.repo, "diff", "--name-only").split("\n")).toEqual([".gitignore", "a.txt"]);
});

test("edits to a file the user wasn't shown stop the merge", async () => {
  const f = setup({
    confirmMerge: async ({ message }) => {
      writeFileSync(join(f.repo, "b.txt"), "1\n2\n3\nmine\n");
      return { message, edits: "combine" };
    },
  });
  writeFileSync(join(f.repo, "b.txt"), "1\n2\n3\n");
  git(f.repo, "add", ".");
  git(f.repo, "commit", "--quiet", "-m", "Add b");
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "agent\none\ntwo\nthree\n");
  writeFileSync(join(cwd, "b.txt"), "agent\n1\n2\n3\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "a.txt"), "one\ntwo\nthree\nmine\n");
  await f.handlers["tasks.merge"]!({ id: task.id });
  expect((await f.settled(task.id)).error).toMatch(/: b\.txt has uncommitted edits/);
  expect(log(f.repo)).toEqual(["Add b", "Initial"]);
});

test.each([
  { lines: "the same", mine: "mine\ntwo\nthree\n", conflict: true },
  { lines: "other", mine: "one\ntwo\nmine\n", conflict: false },
])("the agent reconciles uncommitted edits to $lines lines", async ({ mine, conflict }) => {
  const { shown, confirmMerge } = choosing("agent");
  const f = setup({ confirmMerge, config: { checkCommand: "grep -q both a.txt" } });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "agent\ntwo\nthree\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "a.txt"), mine);
  await f.handlers["tasks.merge"]!({ id: task.id });
  const { request } = await f.session(2);
  expect(shown).toEqual([{ files: ["a.txt"], conflict }]);
  expect(request.cwd).toBe(cwd);
  expect(request.prompt).toContain("- a.txt");
  expect(request.prompt.includes("have conflicts")).toBe(conflict);
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toContain("mine");
  // The folder with the edits is untouched while the agent works.
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe(mine);
  expect(log(f.repo)).toEqual(["Initial"]);

  writeFileSync(join(cwd, "a.txt"), "both\ntwo\nthree\n");
  await f.finish(task);
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  // The task has the edits now, so there was nothing left to ask about.
  expect(shown).toEqual([{ files: ["a.txt"], conflict }, null]);
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("both\ntwo\nthree\n");
  expect(git(f.repo, "status", "--porcelain")).toBe("");
  expect(log(f.repo)).toHaveLength(2);
});

test("lands over an untracked file that is the same as the one the task adds", async () => {
  const { shown, confirmMerge } = choosing(undefined);
  const f = setup({ confirmMerge });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "new\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "b.txt"), "new\n");
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(shown).toEqual([null]);
  expect(readFileSync(join(f.repo, "b.txt"), "utf8")).toBe("new\n");
  expect(git(f.repo, "status", "--porcelain")).toBe("");
  expect(git(f.repo, "show", "HEAD:b.txt")).toBe("new");
});

test("the agent reconciles an untracked file that differs from the one the task adds", async () => {
  const { shown, confirmMerge } = choosing("agent");
  const f = setup({ confirmMerge });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "agent\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "b.txt"), "mine\n");
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.session(2);
  expect(shown).toEqual([{ files: ["b.txt"], conflict: true }]);
  expect(readFileSync(join(cwd, "b.txt"), "utf8")).toContain("mine");
  expect(git(f.repo, "status", "--porcelain")).toBe("?? b.txt");
  expect(readFileSync(join(f.repo, "b.txt"), "utf8")).toBe("mine\n");

  writeFileSync(join(cwd, "b.txt"), "both\n");
  await f.finish(task);
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(shown.at(-1)).toBeNull();
  expect(readFileSync(join(f.repo, "b.txt"), "utf8")).toBe("both\n");
  expect(git(f.repo, "status", "--porcelain")).toBe("");
});

test("edits made after the agent reconciled earlier ones are asked about again", async () => {
  const { shown, confirmMerge } = choosing("agent");
  const f = setup({ confirmMerge });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "agent\ntwo\nthree\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "a.txt"), "mine\ntwo\nthree\n");
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.session(2);
  writeFileSync(join(cwd, "a.txt"), "both\ntwo\nthree\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "a.txt"), "mine\ntwo\nthree\nmore\n");
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.session(3);
  expect(shown.at(-1)).toEqual({ files: ["a.txt"], conflict: false });
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("both\ntwo\nthree\nmore\n");
  await f.finish(task);
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(git(f.repo, "status", "--porcelain")).toBe("");
  expect(git(f.repo, "show", "HEAD:a.txt")).toBe("both\ntwo\nthree\nmore");
});

/** Gives the project an extra directory with its own repository. */
function addDirectory(f: ReturnType<typeof setup>, name: string, branch = "main"): string {
  const folder = join(f.parent, name);
  mkdirSync(folder);
  git(folder, "init", "--quiet", "-b", branch);
  git(folder, "config", "user.name", "Test");
  git(folder, "config", "user.email", "test@example.com");
  writeFileSync(join(folder, "README.md"), "one\ntwo\nthree\n");
  git(folder, "add", ".");
  git(folder, "commit", "--quiet", "-m", "Initial");
  f.db
    .prepare("UPDATE project_device_local SET extra_directory_paths = ?")
    .run(JSON.stringify([folder]));
  return folder;
}

test("lands every directory around uncommitted edits, or none when one conflicts", async () => {
  const { shown, confirmMerge } = choosing("combine");
  const f = setup({ confirmMerge });
  const api = addDirectory(f, "api");
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "agent\none\ntwo\nthree\n");
  writeFileSync(join(cwd, "..", "api", "README.md"), "agent\none\ntwo\nthree\n");
  await f.finish(task);

  writeFileSync(join(api, "README.md"), "one\ntwo\nthree\nmine\n");
  writeFileSync(join(f.repo, "a.txt"), "mine\n");
  await f.handlers["tasks.merge"]!({ id: task.id });
  expect((await f.settled(task.id)).error).toMatch(/a\.txt has uncommitted edits/);
  expect(shown).toEqual([
    { files: ["a.txt"], conflict: true },
    { files: ["README.md"], conflict: false },
  ]);
  expect(log(api)).toEqual(["Initial"]);
  expect(readFileSync(join(api, "README.md"), "utf8")).toBe("one\ntwo\nthree\nmine\n");

  writeFileSync(join(f.repo, "a.txt"), "one\ntwo\nthree\nmine\n");
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  for (const file of [join(api, "README.md"), join(f.repo, "a.txt")])
    expect(readFileSync(file, "utf8")).toBe("agent\none\ntwo\nthree\nmine\n");
  expect(git(api, "status", "--porcelain")).toBe("M README.md");
  expect(log(api)).toHaveLength(2);
});

test.each(["a staged edit", "a renamed file", "an ignored file"])(
  "refuses to land over %s and leaves the checkout as it was",
  async (obstacle) => {
    const f = setup({ confirmMerge: choosing("combine").confirmMerge });
    const task = f.queue(f.projectId);
    const { cwd } = (await f.session(1)).request;
    if (obstacle === "a renamed file") git(cwd, "mv", "a.txt", "z.txt");
    else writeFileSync(join(cwd, "a.txt"), "agent\none\ntwo\nthree\n");
    if (obstacle === "an ignored file") {
      writeFileSync(join(cwd, ".gitignore"), ".env\n");
      writeFileSync(join(cwd, "node_modules"), "newly tracked\n");
      writeFileSync(join(f.repo, "node_modules"), "local build output\n");
    }
    await f.finish(task);
    writeFileSync(join(f.repo, "a.txt"), "one\ntwo\nthree\nmine\n");
    if (obstacle === "a staged edit") git(f.repo, "add", "a.txt");
    const before = git(f.repo, "status", "--porcelain");
    await f.handlers["tasks.merge"]!({ id: task.id });
    expect((await f.settled(task.id)).error).toMatch(
      obstacle === "a staged edit" ? /has staged changes/ : /Git (can't|could not) update develop/,
    );
    expect(git(f.repo, "status", "--porcelain")).toBe(before);
    expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("one\ntwo\nthree\nmine\n");
    if (obstacle === "an ignored file")
      expect(readFileSync(join(f.repo, "node_modules"), "utf8")).toBe("local build output\n");
    expect(log(f.repo)).toEqual(["Initial"]);
  },
);

test("keeps an ignored local file when landing would replace it", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, ".gitignore"), ".env\n");
  writeFileSync(join(cwd, "node_modules"), "newly tracked\n");
  await f.finish(task);
  writeFileSync(join(f.repo, "node_modules"), "local build output\n");
  f.workspaces.merge(task.id);
  expect((await f.settled(task.id)).error).toMatch(/could not update develop.*overwritten/s);
  expect(readFileSync(join(f.repo, "node_modules"), "utf8")).toBe("local build output\n");
  expect(log(f.repo)).toEqual(["Initial"]);
});

test("a reply after merging continues in the same folder from the latest target", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "b\n");
  await f.finish(task);
  f.workspaces.merge(task.id);
  await f.landed(task.id);
  await f.settled(task.id);
  git(f.repo, "checkout", "--quiet", "-b", "other");
  await f.handlers["tasks.respond"]!({ id: task.id, message: "One more thing" });
  expect((await f.session(2)).request.cwd).toBe(cwd);
  expect(existsSync(join(cwd, "b.txt"))).toBe(true);
  writeFileSync(join(cwd, "c.txt"), "c\n");
  await f.finish(task);
  expect(f.workspaces.state(task.id)).toMatchObject({ targetBranch: "develop", unmerged: true });
  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(log(f.repo, "develop")).toEqual(["Fix the login", "Fix the login", "Initial"]);
});

test("merged work is marked done separately, and merging a done task keeps it done", async () => {
  const f = setup();
  const finish = async (title: string, count: number) => {
    const task = f.queue(f.projectId, title);
    writeFileSync(join((await f.session(count)).request.cwd, `${count}.txt`), "new\n");
    await f.finish(task);
    return task;
  };
  const verified = await finish("Verified", 1);
  f.workspaces.merge(verified.id);
  await f.landed(verified.id);
  f.tasks.update({ id: verified.id, status: "done" });
  expect(f.workspaces.state(verified.id)).toMatchObject({ phase: "merged", unmerged: false });

  const late = await finish("Late", 2);
  f.tasks.update({ id: late.id, status: "done" });
  f.workspaces.merge(late.id);
  expect(await f.settled(late.id)).toMatchObject({ phase: "merged", error: null });
  expect(f.tasks.get(late.id).status).toBe("done");
  expect(log(f.repo)).toEqual(["Late", "Verified", "Initial"]);
});

test("links into a removed worktree lead to the folder it was made from", async () => {
  const f = setup({ subfolder: "packages/app" });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "new.txt"), "new\n");
  await f.finish(task);
  expect(f.workspaces.removedFolders(task.id)).toEqual([]);

  f.workspaces.merge(task.id);
  await f.landed(task.id);
  const moved = f.workspaces.removedFolders(task.id);
  expect(moved).toEqual([{ from: resolve(cwd, "../.."), to: f.repo }]);
  await expect(
    resolveFileLink(`${join(cwd, "new.txt")}:1`, null, process.platform, moved),
  ).resolves.toMatchObject({ path: realpathSync(join(f.repo, "packages/app/new.txt")) });
});

test("the per-task choice overrides the project until the first run", async () => {
  const f = setup();
  const choose = (id: string, value: boolean) =>
    f.settings.update({
      scope: "project",
      projectId: f.projectId,
      key: taskWorktreeKey(id),
      value,
    });
  const task = f.tasks.create({ projectId: f.projectId, title: "Here", body: "" });
  choose(task.id, false);
  expect(f.workspaces.state(task.id).worktree).toBe(false);
  f.tasks.update({ id: task.id, status: "queued" });
  f.dispatcher.tick();
  expect((await f.session(1)).request.cwd).toBe(f.repo);
  await f.finish(task);
  choose(task.id, true);
  expect(f.workspaces.state(task.id)).toMatchObject({ worktree: false, phase: "none" });
  expect(() => f.workspaces.merge(task.id)).toThrow(/no worktree/);
  await f.handlers["tasks.respond"]!({ id: task.id, message: "Again" });
  expect((await f.session(2)).request.cwd).toBe(f.repo);
});

test("a project in a subfolder starts there and merges the whole repository's changes", async () => {
  const f = setup({ subfolder: "packages/app" });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  expect(cwd.endsWith(join("packages", "app"))).toBe(true);
  writeFileSync(join(cwd, "a.txt"), "changed\n");
  writeFileSync(join(cwd, "../../root.txt"), "root\n");
  await f.finish(task);
  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(readFileSync(join(f.folder, "a.txt"), "utf8")).toBe("changed\n");
  expect(existsSync(join(f.repo, "root.txt"))).toBe(true);
});

test("folders without Git, a branch, or a commit explain why the task can't start", async () => {
  const plain = setup({ repo: false });
  const detached = setup();
  git(detached.repo, "checkout", "--quiet", "--detach");
  for (const [f, message] of [
    [plain, /not a Git repository/],
    [detached, /no branch checked out/],
  ] as const) {
    const task = f.queue(f.projectId);
    await wait(() => expect(f.tasks.get(task.id).status).toBe("needs_input"));
    expect(f.messages(task.id, "run.start_failed")[0]).toMatch(message);
  }
});

test("a stopped turn is saved", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "half.txt"), "half\n");
  await f.handlers["tasks.update"]!({ id: task.id, status: "draft" });
  await wait(() => expect(log(cwd)).toEqual(["Fix the login", "Initial"]));
});

test("archiving stops a running task and preserves its worktree and unmerged branch", async () => {
  const f = setup();
  const running = f.queue(f.projectId, "Running");
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "b\n");
  await f.handlers["tasks.delete"]!({ id: running.id });
  await wait(() => expect(f.store.runs.list({ taskId: running.id, activeOnly: true })).toEqual([]));
  const saved = f.queue(f.projectId, "Saved");
  const second = (await f.session(2)).request.cwd;
  writeFileSync(join(second, "c.txt"), "c\n");
  await f.finish(saved);
  await f.handlers["tasks.delete"]!({ id: saved.id });
  await f.workspaces.sweep();
  expect(readFileSync(join(cwd, "b.txt"), "utf8")).toBe("b\n");
  expect(readFileSync(join(second, "c.txt"), "utf8")).toBe("c\n");
  expect(git(f.repo, "branch", "--list", "bottleneck/*").split("\n")).toHaveLength(2);
  expect(f.tasks.list()).toEqual([]);
});

test.each(["an unresolved conflict", "a detached HEAD", "another branch", "no folder"])(
  "legacy deletion of a task with %s discards its worktree and branch",
  async (state) => {
    const f = setup();
    const task = f.queue(f.projectId);
    const { cwd } = (await f.session(1)).request;
    writeFileSync(join(cwd, "a.txt"), "task\n");
    await f.finish(task);
    if (state === "an unresolved conflict") {
      writeFileSync(join(f.repo, "a.txt"), "target\n");
      git(f.repo, "commit", "-qam", "Change target");
      f.workspaces.merge(task.id, { resolveConflicts: true });
      await f.session(2);
      await f.finish(task, "needs_input");
    } else if (state === "a detached HEAD") git(cwd, "switch", "--quiet", "--detach");
    else if (state === "another branch") git(cwd, "switch", "--quiet", "-c", "mine");
    else {
      rmSync(cwd, { recursive: true });
      git(f.repo, "worktree", "prune");
    }
    f.db.prepare("UPDATE tasks SET deleted_at = ? WHERE id = ?").run(Date.now(), task.id);
    await f.workspaces.sweep();
    expect(git(f.repo, "branch", "--list", "bottleneck/*")).toBe("");
    expect(existsSync(cwd)).toBe(false);
    // A branch that isn't the task's own is left alone.
    if (state === "another branch")
      expect(git(f.repo, "branch", "--list", "mine")).toContain("mine");
    expect(f.report).not.toHaveBeenCalled();
  },
);

test.each(["in review", "waiting on a permission"])(
  "marking a task %s done without merging discards its worktree and branch",
  async (state) => {
    const f = setup();
    const task = f.queue(f.projectId);
    const { cwd } = (await f.session(1)).request;
    writeFileSync(join(cwd, "b.txt"), "b\n");
    if (state === "in review") await f.finish(task);
    else f.tasks.update({ id: task.id, status: "needs_input", needsInputReason: "permission" });
    await f.handlers["tasks.update"]!({ id: task.id, status: "done" });
    await wait(() => expect(git(f.repo, "branch", "--list", "bottleneck/*")).toBe(""));
    expect(existsSync(cwd)).toBe(false);
    expect(f.tasks.get(task.id).status).toBe("done");
    await wait(() =>
      expect(f.workspaces.state(task.id)).toMatchObject({ phase: "none", unmerged: false }),
    );
    expect(f.report).not.toHaveBeenCalled();
  },
);

test("a reply after finishing without merging starts a new worktree", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "b\n");
  await f.finish(task);
  await f.handlers["tasks.update"]!({ id: task.id, status: "done" });
  await wait(() => expect(f.workspaces.state(task.id).phase).toBe("none"));
  await f.handlers["tasks.respond"]!({ id: task.id, message: "Continue" });
  const again = (await f.session(2)).request.cwd;
  expect(again).not.toBe(f.repo);
  expect(existsSync(join(again, "b.txt"))).toBe(false);
  await f.finish(task);
});

test("changes from a turn outside the app count as unmerged, and merging saves them", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  await f.finish(task);
  expect(f.workspaces.state(task.id).unmerged).toBe(false);
  // Stands in for the CLI resuming the session in the task's worktree.
  const [last] = f.store.runs.list({ taskId: task.id });
  createRunsRepository(f.db).save({ ...last!, id: uuidv7(), origin: "external" });
  writeFileSync(join(cwd, "b.txt"), "b\n");
  expect(f.workspaces.state(task.id).unmerged).toBe(true);
  f.workspaces.merge(task.id);
  await wait(() => expect(existsSync(join(f.repo, "b.txt"))).toBe(true));
});

test("a task finished before discarding existed keeps its worktree", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "b\n");
  await f.finish(task);
  f.tasks.update({ id: task.id, status: "done" });
  await f.workspaces.sweep();
  expect(existsSync(cwd)).toBe(true);
  expect(f.workspaces.state(task.id).unmerged).toBe(true);
});

test("a restart saves unfinished work, and a missing folder is restored from its branch", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  await f.finish(task);
  // Stands in for a crash that left a turn's edits uncommitted.
  writeFileSync(join(cwd, "late.txt"), "late\n");
  await f.stop();
  const next = start(f.db, f.deviceId, f.root);
  cleanups.push(() => next.stop());
  next.dispatcher.start();
  await wait(() => expect(next.workspaces.state(task.id).unmerged).toBe(true));
  await next.settled(task.id);
  expect(log(cwd)).toEqual(["Fix the login", "Initial"]);

  rmSync(cwd, { recursive: true });
  await next.handlers["tasks.respond"]!({ id: task.id, message: "Continue" });
  expect((await next.session(1)).request.cwd).toBe(cwd);
  expect(readFileSync(join(cwd, "late.txt"), "utf8")).toBe("late\n");
  await next.finish(task);
});

test("a merge that landed just before a crash is recognized instead of repeated", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "b\n");
  await f.finish(task);
  // The target already has the squashed commit, but the database never heard about it.
  git(f.repo, "merge", "--quiet", "--squash", f.workspaces.state(task.id).branch!);
  git(f.repo, "commit", "--quiet", "-m", "Fix the login");
  f.workspaces.merge(task.id);
  await wait(() => expect(f.tasks.get(task.id).status).toBe("done"));
  expect(log(f.repo)).toEqual(["Fix the login", "Initial"]);
});

test("a reply sent while the check runs cancels the merge", async () => {
  const f = setup({ config: { checkCommand: "sleep 1" } });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "b.txt"), "b\n");
  await f.finish(task);
  f.workspaces.merge(task.id);
  await wait(() => expect(f.workspaces.state(task.id).phase).toBe("checking"));
  await f.handlers["tasks.respond"]!({ id: task.id, message: "Wait, one change" });
  await f.session(2);
  expect(log(f.repo)).toEqual(["Initial"]);
  expect(f.messages(task.id, "workspace.merge_failed")[0]).toMatch(/nothing was merged/);
});

test("a commit made during the check must pass a fresh check before landing", async () => {
  const f = setup({
    config: {
      checkCommand:
        'if test -f late.txt; then git rev-parse HEAD > "$BOTTLENECK_PROJECT_PATH/../checked"; else echo late > late.txt && git add late.txt && git commit -m Late; fi',
    },
  });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "agent changes\n");
  await f.finish(task);

  f.workspaces.merge(task.id);
  expect((await f.settled(task.id)).error).toMatch(/worktree changed during the merge/);
  expect(log(f.repo)).toEqual(["Initial"]);
  expect(log(cwd)[0]).toBe("Late");
  const tip = git(cwd, "rev-parse", "HEAD");

  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(readFileSync(join(f.parent, "checked"), "utf8").trim()).toBe(tip);
  expect(readFileSync(join(f.repo, "late.txt"), "utf8")).toBe("late\n");
});

test("uncommitted changes made during the check stop the merge", async () => {
  const f = setup({ config: { checkCommand: "echo late edit > late.txt" } });
  git(f.repo, "config", "status.showUntrackedFiles", "no");
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "agent changes\n");
  await f.finish(task);

  f.workspaces.merge(task.id);

  expect((await f.settled(task.id)).error).toMatch(/worktree changed during the merge/);
  expect(log(f.repo)).toEqual(["Initial"]);
  expect(readFileSync(join(cwd, "late.txt"), "utf8")).toBe("late edit\n");
});

test("merge cleanup keeps a worktree with edits made after landing", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "agent changes\n");
  await f.finish(task);

  await f.workspaces.requestMerge(
    task.id,
    async ({ message }) => ({ message }),
    () => writeFileSync(join(cwd, "late.txt"), "late edit\n"),
  );

  await f.landed(task.id);
  expect(log(f.repo)).toEqual(["Fix the login", "Initial"]);
  expect(readFileSync(join(cwd, "late.txt"), "utf8")).toBe("late edit\n");
});

test("pending lines follow a worktree task to its target branch", async () => {
  const f = setup({ config: { copyFiles: [".env"], setupCommand: "" } });
  writeFileSync(join(f.repo, ".env"), "SECRET=1\n");
  writeFileSync(join(f.repo, "unsaved.txt"), "mine\n");
  const changes = (id: string) => f.handlers["tasks.changes"]!({ id });
  const draft = f.tasks.create({ projectId: f.projectId, title: "Later", body: "" });
  const none = { branch: "develop", additions: 0, deletions: 0 };
  // Uncommitted changes in the project folder are not part of a worktree task.
  expect(await changes(draft.id)).toEqual({
    taskId: draft.id,
    ...none,
    conflicts: null,
    directories: [],
  });

  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  expect(await changes(task.id)).toEqual({
    taskId: task.id,
    ...none,
    conflicts: null,
    directories: [{ directory: null, ...none, conflicts: null }],
  });
  // Unsaved work counts during a turn, in edited and new files. Binary files have no lines.
  writeFileSync(join(cwd, "a.txt"), "one\n2\nthree\n");
  writeFileSync(join(cwd, "b.txt"), "new\nlast line");
  writeFileSync(join(cwd, "image.bin"), Buffer.from([1, 0, 10, 10]));
  // The copied file stays out even if the task stops ignoring it.
  writeFileSync(join(cwd, ".gitignore"), "node_modules\n");
  const pending = { branch: "develop", additions: 3, deletions: 2 };
  expect(await changes(task.id)).toMatchObject(pending);
  expect(await f.diffs.diff(task.id)).toMatchObject({
    branch: "develop",
    files: [
      { path: ".gitignore", patch: expect.stringContaining("-.env") },
      { path: "a.txt", patch: expect.stringContaining("-two\n+2") },
      { path: "b.txt", patch: expect.stringContaining("+new\n+last line") },
      { path: "image.bin", patch: "Binary file changed." },
    ],
  });
  await f.finish(task);
  expect(await changes(task.id)).toMatchObject(pending);

  // The target's newer commits and the folder's current branch don't change the result.
  writeFileSync(join(f.repo, "c.txt"), "c\n");
  git(f.repo, "add", "c.txt");
  git(f.repo, "commit", "--quiet", "-m", "Mine");
  git(f.repo, "checkout", "--quiet", "-b", "other");
  expect(await changes(task.id)).toMatchObject(pending);
  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(await changes(task.id)).toMatchObject(none);
  expect(await f.diffs.diff(task.id)).toMatchObject({ branch: "develop", files: [] });
});

test("the target's changes are not pending while a conflict is being resolved", async () => {
  const subject = "feat: add a workflow map";
  const confirmMerge = vi.fn(async ({ message }: MergeApproval) => ({ message }));
  const f = setup({ config: { conventionalCommits: true }, confirmMerge });
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "one\ntask\nthree\n");
  f.sessions[0]!.finish({ message: `Added.\n\nCommit: ${subject}` });
  await wait(() => expect(f.tasks.get(task.id).status).toBe("pending_approval"));
  writeFileSync(join(f.repo, "a.txt"), "one\nmine\nthree\n");
  writeFileSync(join(f.repo, "c.txt"), "1\n2\n3\n4\n5\n");
  git(f.repo, "add", ".");
  git(f.repo, "commit", "--quiet", "-m", "Mine");
  f.workspaces.merge(task.id, { resolveConflicts: true });
  const recovery = await f.session(2);
  writeFileSync(join(cwd, "a.txt"), "one\nboth\nthree\n");
  expect(await f.workspaces.changes(task.id)).toMatchObject({ additions: 1, deletions: 1 });
  const recoverySubject = "test: preserve workflow map coverage";
  recovery.finish({ message: `Resolved.\n\nCommit: ${recoverySubject}` });
  await wait(() => expect(f.tasks.get(task.id).status).toBe("pending_approval"));
  expect(f.events(task.id, "run.exited").at(-1)?.data["commitMessage"]).toBe(recoverySubject);

  await f.handlers["tasks.merge"]!({ id: task.id });
  expect(confirmMerge).toHaveBeenCalledWith(expect.objectContaining({ message: subject }));
  await f.landed(task.id);
  expect(log(f.repo)[0]).toBe(subject);
});

test("pending lines for a task without a worktree are the folder's uncommitted changes", async () => {
  const f = setup({ config: { enabled: false }, subfolder: "packages/app" });
  const task = f.tasks.create({ projectId: f.projectId, title: "Here", body: "" });
  const changes = () => f.workspaces.changes(task.id);
  expect(await changes()).toMatchObject({ branch: "develop", additions: 0, deletions: 0 });
  git(f.repo, "checkout", "--quiet", "-b", "other");
  writeFileSync(join(f.folder, "a.txt"), "one\n");
  writeFileSync(join(f.repo, "root.txt"), "1\n2\n3\n");
  git(f.repo, "add", "root.txt");
  writeFileSync(join(f.repo, "new file.txt"), "1\n");
  expect(await changes()).toMatchObject({ branch: "other", additions: 4, deletions: 2 });
  git(f.repo, "checkout", "--quiet", "--detach");
  expect(await changes()).toMatchObject({ branch: null, additions: 0, deletions: 0 });

  const empty = setup({ config: { enabled: false }, repo: false });
  const other = empty.tasks.create({ projectId: empty.projectId, title: "Here", body: "" });
  expect((await empty.workspaces.changes(other.id)).branch).toBeNull();
  git(empty.repo, "init", "--quiet", "-b", "develop");
  writeFileSync(join(empty.repo, "staged.txt"), "1\n2\n");
  git(empty.repo, "add", ".");
  writeFileSync(join(empty.repo, "new.txt"), "1\n");
  expect(await empty.workspaces.changes(other.id)).toMatchObject({
    branch: "develop",
    additions: 3,
    deletions: 0,
  });
});

test("a finished card's column depends on what its turn left", async () => {
  const f = setup();
  const [merges, edits, clean] = [uuidv7(), uuidv7(), uuidv7()];
  const named = { [merges]: "Ready to merge", [edits]: "Folder edits", [clean]: "Clean" };
  const review = standardLayout.columns.find(({ name }) => name === "Review")!;
  const columns = standardLayout.columns.flatMap((item): BoardLayout["columns"] => {
    if (item.name === "Working")
      return [
        {
          ...item,
          finishRules: [
            { when: { kind: "merge", unmerged: true }, to: merges },
            { when: { kind: "folder", changed: true }, to: edits },
            { when: { kind: "folder", changed: false }, to: clean },
          ],
        },
      ];
    if (item !== review) return [item];
    return [item, ...Object.entries(named).map(([id, name]) => ({ ...review, id, name }))];
  });
  const layout = { ...standardLayout, columns };
  createBoardService(f.db, f.deviceId, f.settings, f.tasks, f.replies).save({ layout, moves: [] });
  const columnOf = ({ id }: Task) => resolveColumn(layout, f.tasks.get(id)).name;

  const changed = f.queue(f.projectId);
  writeFileSync(join((await f.session(1)).request.cwd, "a.txt"), "changed\n");
  await f.finish(changed);
  expect(columnOf(changed)).toBe("Ready to merge");
  // The project folder's edits aren't a worktree task's.
  writeFileSync(join(f.repo, "mine.txt"), "mine\n");
  const answered = f.queue(f.projectId);
  await f.session(2);
  await f.finish(answered);
  expect(columnOf(answered)).toBe("Review");

  f.settings.update({
    scope: "project",
    projectId: f.projectId,
    key: worktreeConfigKey,
    value: { enabled: false },
  });
  const inFolder = f.queue(f.projectId);
  await f.session(3);
  await f.finish(inFolder);
  expect(columnOf(inFolder)).toBe("Folder edits");
  rmSync(join(f.repo, "mine.txt"));
  const tidy = f.queue(f.projectId);
  await f.session(4);
  await f.finish(tidy);
  expect(columnOf(tidy)).toBe("Clean");
  // Without Git, neither is known.
  rmSync(join(f.repo, ".git"), { recursive: true });
  const unknown = f.queue(f.projectId);
  await f.session(5);
  await f.finish(unknown);
  expect(columnOf(unknown)).toBe("Review");
  expect(f.report).not.toHaveBeenCalled();
});

test("a workflow can mark a task done by itself, but never one with unmerged changes", async () => {
  const f = setup();
  const done = standardLayout.columns.find(({ name }) => name === "Done")!.id;
  const layout = {
    ...standardLayout,
    columns: standardLayout.columns.map((item) =>
      item.name === "Working" ? { ...item, whenFinished: done } : item,
    ),
  };
  createBoardService(f.db, f.deviceId, f.settings, f.tasks, f.replies).save({ layout, moves: [] });
  const changed = f.queue(f.projectId);
  const kept = (await f.session(1)).request.cwd;
  writeFileSync(join(kept, "a.txt"), "changed\n");
  await f.finish(changed);
  await f.settled(changed.id);
  expect(resolveColumn(layout, f.tasks.get(changed.id)).name).toBe("Review");
  expect(readFileSync(join(kept, "a.txt"), "utf8")).toBe("changed\n");

  const answered = f.queue(f.projectId);
  const { cwd } = (await f.session(2)).request;
  await f.finish(answered, "done");
  // Its empty worktree goes, as when the user marks a task done.
  await wait(() => expect(existsSync(cwd)).toBe(false));
  expect(existsSync(kept)).toBe(true);
});

test("a turn still finishes when what it left can't be read", async () => {
  const f = setup({ config: { enabled: false } });
  vi.spyOn(f.workspaces, "turnOutcome").mockRejectedValue(new Error("Git failed"));
  const task = f.queue(f.projectId);
  await f.session(1);
  await f.finish(task);
  expect(f.report).toHaveBeenCalledWith(new Error("Git failed"));
});

test("a worktree task's diff can show uncommitted work, the latest turn, or one commit", async () => {
  const f = setup({ config: { copyFiles: [".env"], checkCommand: "test ! -f b.txt" } });
  writeFileSync(join(f.repo, ".env"), "SECRET=1\n");
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  const options = () => f.diffs.options(task.id);
  const paths = async (compare?: DiffComparison) =>
    (await f.handlers["tasks.diff"]!({ id: task.id, ...(compare ? { compare } : {}) })).files.map(
      ({ path }) => path,
    );
  expect(await options()).toMatchObject({ targetBranch: "develop", latestTurn: true, commits: [] });
  writeFileSync(join(cwd, "a.txt"), "one\n");
  expect(await paths({ kind: "turn" })).toEqual(["a.txt"]);
  expect(await paths({ kind: "uncommitted" })).toEqual(["a.txt"]);
  await f.finish(task);
  expect(await paths({ kind: "uncommitted" })).toEqual([]);
  expect(await paths({ kind: "turn" })).toEqual(["a.txt"]);

  f.replies.submit({ id: task.id, message: "Add b" });
  f.dispatcher.tick();
  await f.session(2);
  // Copied files are never the task's changes, even if it stops ignoring them.
  writeFileSync(join(cwd, ".gitignore"), "node_modules\n");
  writeFileSync(join(cwd, "b.txt"), "b\n");
  expect(await paths({ kind: "turn" })).toEqual([".gitignore", "b.txt"]);
  expect(await paths({ kind: "uncommitted" })).toEqual([".gitignore", "b.txt"]);
  await f.finish(task);
  expect(await paths({ kind: "turn" })).toEqual([".gitignore", "b.txt"]);
  expect(await paths()).toEqual([".gitignore", "a.txt", "b.txt"]);

  const { commits, branch } = await options();
  expect(branch).toMatch(/^bottleneck\//);
  expect(commits.map(({ message }) => message)).toEqual(["Add b", "Fix the login"]);
  expect(await paths({ kind: "commit", commit: commits[1]!.commit })).toEqual(["a.txt"]);

  // The target merged before the check failed is not part of the turn that fixes it.
  writeFileSync(join(f.repo, "c.txt"), "c\n");
  git(f.repo, "add", "c.txt");
  git(f.repo, "commit", "--quiet", "-m", "Mine");
  const unrelated = git(f.repo, "commit-tree", "HEAD^{tree}", "-m", "Elsewhere");
  f.workspaces.merge(task.id);
  await f.settled(task.id);
  f.workspaces.resolveCheck(task.id, "fix");
  await f.session(3);
  rmSync(join(cwd, "b.txt"));
  expect(await paths({ kind: "turn" })).toEqual(["b.txt"]);
  await f.finish(task);
  expect(await paths({ kind: "turn" })).toEqual(["b.txt"]);
  expect((await options()).commits).toHaveLength(4);
  await expect(paths({ kind: "commit", commit: unrelated })).rejects.toThrow("no longer");
});

test("changes can be compared with another local or remote branch", async () => {
  const f = setup();
  git(f.repo, "update-ref", "refs/remotes/origin/develop", "HEAD");
  git(f.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
  writeFileSync(join(f.repo, "b.txt"), "b\n");
  git(f.repo, "add", "b.txt");
  git(f.repo, "commit", "--quiet", "-m", "Not pushed");
  git(f.repo, "branch", "unrelated", git(f.repo, "commit-tree", "HEAD^{tree}", "-m", "Elsewhere"));
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "a.txt"), "one\n");
  const compare = async (id: string, branch: string) => {
    const diff = await f.diffs.diff(id, { kind: "changes", branch });
    return { branch: diff.branch, paths: diff.files.map(({ path }) => path) };
  };
  expect((await f.diffs.options(task.id)).branches.sort()).toEqual([
    "develop",
    "origin/develop",
    "unrelated",
  ]);
  const remote = { branch: "origin/develop", paths: ["a.txt", "b.txt"] };
  expect(await compare(task.id, "origin/develop")).toEqual(remote);
  expect(await compare(task.id, "develop")).toEqual({ branch: "develop", paths: ["a.txt"] });
  await expect(compare(task.id, "unrelated")).rejects.toThrow("shares no history");
  await expect(compare(task.id, "develop~1")).rejects.toThrow("no branch named");

  // The saved branch still answers when the worktree's folder is gone.
  await f.finish(task);
  rmSync(cwd, { recursive: true });
  expect(await compare(task.id, "origin/develop")).toEqual(remote);
  for (const kind of ["uncommitted", "staged", "unstaged"] as const)
    expect((await f.diffs.diff(task.id, { kind })).files).toEqual([]);
  // Looking at another branch does not change where the task merges.
  expect(f.workspaces.state(task.id).targetBranch).toBe("develop");
});

test("two branches can be compared after the task's work has merged", async () => {
  const f = setup();
  const api = addDirectory(f, "pipelineapi", "master");
  const commit = (name: string) => {
    writeFileSync(join(api, name), `${name}\n`);
    git(api, "add", name);
    git(api, "commit", "--quiet", "-m", name);
  };
  const feature = "feature/separate-endpoints";
  git(api, "switch", "--quiet", "-c", feature);
  commit("feature.txt");
  // Work that reached master after the split is not part of the feature.
  git(api, "switch", "--quiet", "master");
  commit("master.txt");
  git(api, "update-ref", "refs/remotes/origin/master", "master");
  git(api, "switch", "--quiet", feature);

  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  const worktree = join(cwd, "..", "pipelineapi");
  writeFileSync(join(worktree, "README.md"), "one\nagent\nthree\n");
  await f.finish(task);
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(existsSync(worktree)).toBe(false);
  writeFileSync(join(api, "README.md"), "not committed\n");
  const before = [git(api, "status", "--porcelain"), git(api, "for-each-ref")];

  const input = { id: task.id, directory: "pipelineapi" };
  const options = await f.handlers["tasks.diffOptions"]!(input);
  expect(options).toMatchObject({ branch: null, targetBranch: feature, commits: [] });
  expect(options.branches.sort()).toEqual([feature, "master", "origin/master"]);
  expect((await f.handlers["tasks.diffOptions"]!({ id: task.id })).branches).toEqual(["develop"]);
  expect((await f.handlers["tasks.diff"]!(input)).files).toEqual([]);

  const patch = "@@ -1,3 +1,3 @@\n one\n-two\n+agent\n three\n";
  const files = [
    { path: "README.md", previousPath: null, patch },
    { path: "feature.txt", previousPath: null, patch: "@@ -0,0 +1 @@\n+feature.txt\n" },
  ];
  for (const base of ["master", "origin/master"]) {
    const compare = { kind: "branches", base, compare: feature } as const;
    expect(await f.handlers["tasks.diff"]!({ ...input, compare })).toEqual({
      taskId: task.id,
      branch: base,
      files,
      truncated: false,
    });
    expect(
      (await f.handlers["tasks.diffFile"]!({ ...input, compare, path: "README.md" })).file,
    ).toEqual(files[0]);
  }
  const paths = async (base: string, compare: string) =>
    (await f.diffs.diff(task.id, { kind: "branches", base, compare }, "pipelineapi")).files.map(
      ({ path }) => path,
    );
  expect(await paths(feature, "master")).toEqual(["master.txt"]);
  expect(await paths(feature, feature)).toEqual([]);
  await expect(paths("master~1", feature)).rejects.toThrow("no branch named master~1");
  await expect(paths("master", "--all")).rejects.toThrow("no branch named --all");
  git(api, "branch", "unrelated", git(api, "commit-tree", "HEAD^{tree}", "-m", "Elsewhere"));
  await expect(paths("master", "unrelated")).rejects.toThrow("shares no history with master");
  git(api, "branch", "-D", "unrelated");
  expect([git(api, "status", "--porcelain"), git(api, "for-each-ref")]).toEqual(before);
});

test("a project's branches can be compared, even with a detached HEAD", async () => {
  const f = setup();
  git(f.repo, "switch", "--quiet", "-c", "feature");
  writeFileSync(join(f.repo, "b.txt"), "b\n");
  git(f.repo, "add", "b.txt");
  git(f.repo, "commit", "--quiet", "-m", "Add b");
  git(f.repo, "switch", "--quiet", "--detach", "develop");
  const id = f.projectId;
  const compare = { kind: "branches", base: "develop", compare: "feature" } as const;
  const options = await f.handlers["projects.diffOptions"]!({ id });
  expect(options).toMatchObject({ branch: null, commits: [] });
  expect(options.branches.sort()).toEqual(["develop", "feature"]);
  expect(await f.handlers["projects.diff"]!({ id, compare })).toMatchObject({
    branch: "develop",
    files: [{ path: "b.txt", patch: "@@ -0,0 +1 @@\n+b\n" }],
  });
  expect(
    (await f.handlers["projects.diffFile"]!({ id, compare, path: "b.txt" })).file,
  ).toMatchObject({ path: "b.txt" });

  const empty = setup({ repo: false });
  await expect(empty.diffs.projectDiff(empty.projectId, compare)).rejects.toThrow(
    "no Git repository",
  );
});

test("one file of a diff can be read with every unchanged line, and nothing else can", async () => {
  const f = setup({ config: { enabled: false }, subfolder: "packages/app" });
  const numbers = Array.from({ length: 30 }, (_, index) => `${index + 1}`);
  const text = (lines: string[]) => `${lines.join("\n")}\n`;
  writeFileSync(join(f.repo, "long.txt"), text(numbers));
  git(f.repo, "add", ".");
  git(f.repo, "commit", "--quiet", "-m", "Add long");
  // A user's own setting must not change how much context mods get.
  git(f.repo, "config", "diff.context", "0");
  git(f.repo, "mv", "long.txt", "moved [1].txt");
  writeFileSync(
    join(f.repo, "moved [1].txt"),
    text(numbers.map((line) => (line === "15" ? "new" : line))),
  );
  writeFileSync(join(f.repo, "untracked.txt"), "1\n");
  writeFileSync(join(f.repo, ".env"), "SECRET=1\n");
  const task = f.tasks.create({ projectId: f.projectId, title: "Here", body: "" });
  const file = async (path: string, compare?: DiffComparison) =>
    (await f.handlers["tasks.diffFile"]!({ id: task.id, path, ...(compare ? { compare } : {}) }))
      .file;

  const [renamed] = (await f.diffs.diff(task.id)).files;
  expect(renamed).toMatchObject({
    previousPath: "long.txt",
    patch: "@@ -12,7 +12,7 @@\n 12\n 13\n 14\n-15\n+new\n 16\n 17\n 18\n",
  });
  const full = await file("moved [1].txt");
  expect(full).toMatchObject({ path: "moved [1].txt", previousPath: "long.txt" });
  expect(full!.patch).toBe(
    `@@ -1,30 +1,30 @@\n${numbers.map((line) => (line === "15" ? "-15\n+new\n" : ` ${line}\n`)).join("")}`,
  );
  expect(await file("untracked.txt")).toMatchObject({ patch: "@@ -0,0 +1 @@\n+1\n" });

  // Unchanged, ignored, missing, and outside files, and folders, are not in the diff.
  for (const path of ["packages/app/a.txt", ".env", "nope.txt", "packages", "../x", "/etc/hosts"])
    expect(await file(path)).toBeNull();
  const { commits } = await f.diffs.options(task.id);
  const commit = { kind: "commit", commit: commits[0]!.commit } as const;
  expect((await file("long.txt", commit))!.patch).toContain("+30\n");
  expect(await file("untracked.txt", commit)).toBeNull();
});

test("a project folder task compares branches and commits but has no latest turn", async () => {
  const f = setup({ config: { enabled: false }, subfolder: "packages/app" });
  git(f.repo, "update-ref", "refs/remotes/origin/develop", "HEAD");
  writeFileSync(join(f.repo, "b.txt"), "b\n");
  git(f.repo, "add", "b.txt");
  git(f.repo, "commit", "--quiet", "-m", "Add b");
  writeFileSync(join(f.repo, "c.txt"), "c\n");
  const task = f.tasks.create({ projectId: f.projectId, title: "Here", body: "" });
  const paths = async (compare?: DiffComparison) =>
    (await f.diffs.diff(task.id, compare)).files.map(({ path }) => path);
  const options = await f.diffs.options(task.id);
  expect(options).toMatchObject({
    branch: "develop",
    targetBranch: "develop",
    latestTurn: false,
    commits: [{ message: "Add b" }, { message: "Initial" }],
  });
  expect(await paths()).toEqual(["c.txt"]);
  expect(await paths({ kind: "uncommitted" })).toEqual(["c.txt"]);
  expect(await paths({ kind: "changes", branch: "origin/develop" })).toEqual(["b.txt", "c.txt"]);
  expect(await paths({ kind: "commit", commit: options.commits[0]!.commit })).toEqual(["b.txt"]);
  // The first commit has no parent.
  expect(await paths({ kind: "commit", commit: options.commits[1]!.commit })).toEqual([
    ".gitignore",
    "packages/app/a.txt",
  ]);
  await expect(paths({ kind: "turn" })).rejects.toThrow("Only tasks with a worktree");

  const empty = setup({ config: { enabled: false }, repo: false });
  const other = empty.tasks.create({ projectId: empty.projectId, title: "Here", body: "" });
  const none = { branches: [], latestTurn: false, commits: [] };
  expect(await empty.diffs.options(other.id)).toMatchObject({ branch: null, ...none });
  git(empty.repo, "init", "--quiet", "-b", "develop");
  expect(await empty.diffs.options(other.id)).toMatchObject({
    branch: "develop",
    ...none,
  });
});

test("a project's folder can be compared without a task", async () => {
  const f = setup();
  git(f.repo, "update-ref", "refs/remotes/origin/develop", "HEAD");
  writeFileSync(join(f.repo, "b.txt"), "b\n");
  git(f.repo, "add", "b.txt");
  git(f.repo, "commit", "--quiet", "-m", "Add b");
  writeFileSync(join(f.repo, "c.txt"), "c\n");
  const id = f.projectId;
  const diff = async (compare?: DiffComparison) =>
    f.handlers["projects.diff"]!({ id, ...(compare ? { compare } : {}) });
  const paths = async (compare?: DiffComparison) =>
    (await diff(compare)).files.map(({ path }) => path);

  const options = await f.handlers["projects.diffOptions"]!({ id });
  expect(options).toMatchObject({
    projectId: id,
    branch: "develop",
    commits: [{ message: "Add b" }, { message: "Initial" }],
  });
  expect(await diff()).toMatchObject({ projectId: id, branch: "develop", truncated: false });
  expect(await paths()).toEqual(["c.txt"]);
  expect(await paths({ kind: "changes", branch: "origin/develop" })).toEqual(["b.txt", "c.txt"]);
  expect(await paths({ kind: "commit", commit: options.commits[0]!.commit })).toEqual(["b.txt"]);
  await expect(paths({ kind: "turn" })).rejects.toThrow("Only tasks with a worktree");

  const file = async (path: string) =>
    (await f.handlers["projects.diffFile"]!({ id, path })).file?.patch;
  expect(await file("c.txt")).toBe("@@ -0,0 +1 @@\n+c\n");
  expect(await file("b.txt")).toBeUndefined();

  await expect(
    (async () => f.handlers["projects.diff"]!({ id: f.deviceId }))(),
  ).rejects.toMatchObject({ code: "not_found" });

  const empty = setup({ repo: false });
  expect(await empty.diffs.projectOptions(empty.projectId)).toMatchObject({ branch: null });
  expect((await empty.diffs.projectDiff(empty.projectId)).files).toEqual([]);
});

test("a project's extra directories can be listed and compared by name", async () => {
  const f = setup({ subfolder: "packages/app" });
  const id = f.projectId;
  const api = addDirectory(f, "api");
  const plain = join(f.parent, "plain");
  mkdirSync(plain);
  const extras = [api, plain, join(f.parent, "missing"), join(f.repo, "packages")];
  f.db
    .prepare("UPDATE project_device_local SET extra_directory_paths = ?")
    .run(JSON.stringify(extras));
  // Folders outside Git or in a checkout already listed are left out.
  expect(await f.handlers["projects.directories"]!({ id })).toEqual({
    projectId: id,
    directories: [
      { directory: null, name: "app" },
      { directory: "api", name: "api" },
    ],
  });

  const commit = git(api, "rev-parse", "HEAD");
  const input = { id, directory: "api" };
  const compare = { kind: "commit", commit } as const;
  const files = [{ path: "README.md" }];
  expect(await f.handlers["projects.diffOptions"]!(input)).toMatchObject({
    branch: "main",
    branches: ["main"],
    commits: [{ commit }],
  });
  const comparisons: DiffComparison[] = [compare, { kind: "commits", commits: [commit] }];
  for (const comparison of comparisons)
    expect(await f.handlers["projects.diff"]!({ ...input, compare: comparison })).toMatchObject({
      branch: "main",
      files,
    });
  expect(
    (await f.handlers["projects.diffFile"]!({ ...input, compare, path: "README.md" })).file,
  ).toMatchObject(files[0]!);
  await expect(f.diffs.projectDiff(id, compare)).rejects.toThrow("no longer in the project's");
  await expect(f.diffs.projectDiff(id, compare, "other")).rejects.toMatchObject({
    code: "not_found",
  });
});

test("project commits can be diffed from a local ref or detached HEAD", async () => {
  const f = setup();
  git(f.repo, "switch", "--quiet", "-c", "feature");
  writeFileSync(join(f.repo, "feature.txt"), "feature\n");
  git(f.repo, "add", "feature.txt");
  git(f.repo, "commit", "--quiet", "-m", "Feature");
  const commit = git(f.repo, "rev-parse", "HEAD");
  const compare = { kind: "commit", commit } as const;
  git(f.repo, "switch", "--quiet", "develop");
  const paths = async () =>
    (await f.diffs.projectDiff(f.projectId, compare)).files.map((file) => file.path);
  expect(await paths()).toEqual(["feature.txt"]);
  expect(await f.diffs.projectFile(f.projectId, "feature.txt", compare)).toMatchObject({
    file: { patch: "@@ -0,0 +1 @@\n+feature\n" },
  });
  git(f.repo, "tag", "feature-only", commit);
  git(f.repo, "branch", "-D", "feature");
  expect(await paths()).toEqual(["feature.txt"]);
  git(f.repo, "tag", "-d", "feature-only");
  await expect(paths()).rejects.toThrow("no longer in the project's Git history");
  const linked = join(f.repo, "..", "detached");
  git(f.repo, "worktree", "add", "--quiet", "--detach", linked, commit);
  expect(await paths()).toEqual(["feature.txt"]);
  git(f.repo, "worktree", "remove", linked);
  git(f.repo, "switch", "--quiet", "--detach", commit);
  expect(await paths()).toEqual(["feature.txt"]);
});

test("several commits combine without the commits between them", async () => {
  const f = setup({ config: { enabled: false } });
  const commit = (name: string, text: string) => {
    writeFileSync(join(f.repo, name), text);
    git(f.repo, "add", ".");
    git(f.repo, "commit", "--quiet", "-m", name);
    return git(f.repo, "rev-parse", "HEAD");
  };
  const diff = async (...commits: string[]) =>
    (await f.diffs.projectDiff(f.projectId, { kind: "commits", commits })).files.map(
      ({ path, patch }) => [path, patch],
    );
  const initial = git(f.repo, "rev-parse", "HEAD");
  const first = commit("n.txt", "1\n");
  const second = commit("n.txt", "2\n");
  const third = commit("n.txt", "3\n");
  const fourth = commit("n.txt", "4\n");
  const short = (id: string) => id.slice(0, 8);

  // An unbroken run is one net diff, whatever order it is given in.
  expect(await diff(second, fourth, third)).toEqual([["n.txt", "@@ -1 +1 @@\n-1\n+4\n"]]);
  expect((await diff(initial, first)).map(([path]) => path)).toEqual([
    ".gitignore",
    "a.txt",
    "n.txt",
  ]);
  // Skipping the third commit leaves its change out.
  const compare = { kind: "commits", commits: [fourth, second, first] } as const;
  const patch =
    `Commits ${short(first)} to ${short(second)}\n@@ -0,0 +1 @@\n+2\n` +
    `Commit ${short(fourth)}\n@@ -1 +1 @@\n-3\n+4\n`;
  expect(await diff(...compare.commits)).toEqual([["n.txt", patch]]);
  expect(
    await f.diffs.projectFile(f.projectId, "n.txt", { ...compare, commits: [...compare.commits] }),
  ).toMatchObject({ file: { patch } });

  // A merge already has the commits it brought in, so they aren't shown twice.
  git(f.repo, "switch", "--quiet", "-c", "side", third);
  const side = commit("side.txt", "side\n");
  git(f.repo, "switch", "--quiet", "develop");
  git(f.repo, "merge", "--quiet", "--no-ff", "-m", "Merge", "side");
  const merge = git(f.repo, "rev-parse", "HEAD");
  const both = [
    ["n.txt", "@@ -1 +1 @@\n-3\n+4\n"],
    ["side.txt", "@@ -0,0 +1 @@\n+side\n"],
  ];
  expect(await diff(merge, side, fourth)).toEqual(both);
  // Without the merge, each branch's commit still shows.
  expect((await diff(side, fourth)).sort()).toEqual(both);

  const tree = git(f.repo, "rev-parse", "HEAD^{tree}");
  for (const missing of ["f".repeat(40), tree])
    await expect(diff(first, missing)).rejects.toThrow("no longer in the project's Git history");
  const task = f.tasks.create({ projectId: f.projectId, title: "Here", body: "" });
  git(f.repo, "switch", "--quiet", "--detach", first);
  git(f.repo, "switch", "--quiet", "-c", "other");
  await expect(f.diffs.diff(task.id, { kind: "commits", commits: [first, side] })).rejects.toThrow(
    "no longer on the branch",
  );
});

test("patches use repository-relative paths and include staged, unstaged, and untracked files", async () => {
  const f = setup({ config: { enabled: false }, subfolder: "packages/app" });
  const task = f.tasks.create({ projectId: f.projectId, title: "Inspect changes", body: "" });
  git(f.repo, "mv", "packages/app/a.txt", "renamed file.txt");
  writeFileSync(join(f.repo, "renamed file.txt"), "one\nupdated\nthree\n");
  writeFileSync(join(f.repo, "staged.txt"), "staged\n");
  git(f.repo, "add", "staged.txt");
  writeFileSync(join(f.repo, "binary.bin"), Buffer.from([0, 10]));
  writeFileSync(join(f.repo, "new file.txt"), "no newline");
  writeFileSync(join(f.repo, ".env"), "IGNORED=1\n");

  expect(await f.handlers["tasks.diff"]!({ id: task.id })).toEqual({
    taskId: task.id,
    branch: "develop",
    files: [
      {
        path: "renamed file.txt",
        previousPath: "packages/app/a.txt",
        patch: "@@ -1,3 +1,3 @@\n one\n-two\n+updated\n three\n",
      },
      { path: "staged.txt", previousPath: null, patch: "@@ -0,0 +1 @@\n+staged\n" },
      { path: "binary.bin", previousPath: null, patch: "Binary file changed." },
      {
        path: "new file.txt",
        previousPath: null,
        patch: "@@ -0,0 +1 @@\n+no newline\n\\ No newline at end of file\n",
      },
    ],
    truncated: false,
  });
});

test("staged and unstaged changes can be shown separately", async () => {
  const f = setup({ config: { enabled: false }, subfolder: "packages/app" });
  const id = f.projectId;
  const task = f.tasks.create({ projectId: id, title: "Inspect changes", body: "" });
  const file = "packages/app/a.txt";
  // One file has both kinds of change.
  writeFileSync(join(f.repo, file), "one\nstaged\nthree\n");
  writeFileSync(join(f.repo, "added.txt"), "added\n");
  git(f.repo, "add", ".");
  writeFileSync(join(f.repo, file), "one\nstaged\nunstaged\n");
  writeFileSync(join(f.repo, "new.txt"), "new\n");
  const status = git(f.repo, "status", "--porcelain");

  const staged = [
    { path: "added.txt", previousPath: null, patch: "@@ -0,0 +1 @@\n+added\n" },
    { path: file, previousPath: null, patch: "@@ -1,3 +1,3 @@\n one\n-two\n+staged\n three\n" },
  ];
  const unstaged = [
    {
      path: file,
      previousPath: null,
      patch: "@@ -1,3 +1,3 @@\n one\n staged\n-three\n+unstaged\n",
    },
    { path: "new.txt", previousPath: null, patch: "@@ -0,0 +1 @@\n+new\n" },
  ];
  for (const [kind, files] of [
    ["staged", staged],
    ["unstaged", unstaged],
  ] as const) {
    const compare = { kind };
    expect(await f.handlers["tasks.diff"]!({ id: task.id, compare })).toMatchObject({ files });
    expect(await f.handlers["projects.diff"]!({ id, compare })).toMatchObject({ files });
  }
  const one = async (path: string, kind: "staged" | "unstaged") =>
    (await f.handlers["projects.diffFile"]!({ id, path, compare: { kind } })).file;
  expect(await one(file, "staged")).toEqual(staged[1]);
  expect(await one(file, "unstaged")).toEqual(unstaged[0]);
  expect(await one("new.txt", "staged")).toBeNull();
  expect(await one("added.txt", "unstaged")).toBeNull();
  expect(git(f.repo, "status", "--porcelain")).toBe(status);
});

test("staged changes can be shown before the first commit", async () => {
  const f = setup({ repo: false });
  git(f.repo, "init", "--quiet", "-b", "develop");
  writeFileSync(join(f.repo, "first.txt"), "first\n");
  git(f.repo, "add", "first.txt");
  const patch = async (kind: "staged" | "unstaged") =>
    (await f.diffs.projectFile(f.projectId, "first.txt", { kind })).file?.patch;
  expect(await patch("staged")).toBe("@@ -0,0 +1 @@\n+first\n");
  expect(await patch("unstaged")).toBeUndefined();
});

test("conflicted files are unstaged, and don't mix up other files' patches", async () => {
  const f = setup();
  const commit = (message: string) => {
    git(f.repo, "add", "--all");
    git(f.repo, "commit", "--quiet", "-m", message);
  };
  const write = (path: string, text: string) => writeFileSync(join(f.repo, path), text);
  for (const path of ["kept.txt", "removed.txt", "z.txt"]) write(path, "base\n");
  commit("Base");
  git(f.repo, "switch", "--quiet", "-c", "theirs");
  write("a.txt", "theirs\n");
  write("brought.txt", "brought\n");
  write("removed.txt", "theirs\n");
  rmSync(join(f.repo, "kept.txt"));
  commit("Theirs");
  git(f.repo, "switch", "--quiet", "develop");
  write("a.txt", "ours\n");
  write("kept.txt", "ours\n");
  rmSync(join(f.repo, "removed.txt"));
  commit("Ours");
  expect(() => git(f.repo, "merge", "--quiet", "theirs")).toThrow();
  write("z.txt", "edited\n");

  const patches = async (kind: "staged" | "unstaged") =>
    (await f.diffs.projectDiff(f.projectId, { kind })).files.map(({ path, patch }) => [
      path,
      patch,
    ]);
  expect(await patches("staged")).toEqual([["brought.txt", "@@ -0,0 +1 @@\n+brought\n"]]);
  // `kept.txt` conflicts too, but still matches this side.
  expect(await patches("unstaged")).toEqual([
    ["a.txt", expect.stringMatching(/\+<<<<<<< [\s\S]* ours\n[\s\S]*\+theirs\n\+>>>>>>> /)],
    ["z.txt", "@@ -1 +1 @@\n-base\n+edited\n"],
    ["removed.txt", "@@ -0,0 +1 @@\n+theirs\n"],
  ]);
  const removed = await f.diffs.projectFile(f.projectId, "removed.txt", { kind: "unstaged" });
  expect(removed.file?.patch).toBe("@@ -0,0 +1 @@\n+theirs\n");
});

test("an oversized tracked patch leaves the file list and smaller previews available", async () => {
  const f = setup({ config: { enabled: false } });
  const id = f.projectId;
  writeFileSync(join(f.repo, "old.txt"), "first line\nold\nlast line\n");
  git(f.repo, "add", "old.txt");
  git(f.repo, "commit", "--quiet", "-m", "Add small file");
  // This one patch exceeds the general Git subprocess buffer of 64 MiB.
  writeFileSync(join(f.repo, "a.txt"), Buffer.alloc(65 * 1024 * 1024, "x"));
  git(f.repo, "mv", "old.txt", "b [1].txt");
  writeFileSync(join(f.repo, "b [1].txt"), "first line\nnew\nlast line\n");
  writeFileSync(join(f.repo, "c.txt"), "untracked\n");

  expect(await f.handlers["projects.diff"]!({ id })).toMatchObject({
    files: [
      { path: "a.txt", previousPath: null, patch: null },
      {
        path: "b [1].txt",
        previousPath: "old.txt",
        patch: "@@ -1,3 +1,3 @@\n first line\n-old\n+new\n last line\n",
      },
      { path: "c.txt", previousPath: null, patch: "@@ -0,0 +1 @@\n+untracked\n" },
    ],
    truncated: true,
  });
  expect(await f.handlers["projects.diffFile"]!({ id, path: "a.txt" })).toMatchObject({
    file: { path: "a.txt", previousPath: null, patch: null },
  });
});

base.skipIf(process.platform === "win32")(
  "keeps a file type change and the next file's patch separate",
  async () => {
    const f = setup({ config: { enabled: false } });
    const task = f.tasks.create({ projectId: f.projectId, title: "Inspect changes", body: "" });
    rmSync(join(f.repo, "a.txt"));
    symlinkSync("b.txt", join(f.repo, "a.txt"));
    writeFileSync(join(f.repo, "b.txt"), "new file\n");
    expect((await f.diffs.diff(task.id)).files).toEqual([
      { path: "a.txt", previousPath: null, patch: expect.stringMatching(/-one[\s\S]*\+b\.txt/) },
      { path: "b.txt", previousPath: null, patch: expect.stringContaining("+new file") },
    ]);
  },
);

test("changing a worktree task's branch changes where it merges, not the project folder", async () => {
  const f = setup();
  git(f.repo, "branch", "release");
  git(f.repo, "switch", "--quiet", "--orphan", "unrelated");
  git(f.repo, "commit", "--quiet", "--allow-empty", "-m", "Other");
  git(f.repo, "switch", "--quiet", "develop");
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  const set = (branch: string) => f.handlers["tasks.setBranch"]!({ id: task.id, branch });
  await expect(set("release")).rejects.toThrow(/Wait for the agent/);
  writeFileSync(join(cwd, "b.txt"), "new\n");
  await f.finish(task);

  const { branches } = await f.handlers["tasks.branches"]!({ id: task.id });
  expect([...branches].sort()).toEqual(["develop", "release", "unrelated"]);
  await expect(set("missing")).rejects.toThrow(/no local branch/);
  await expect(set("unrelated")).rejects.toThrow(/no history/);
  expect(await set("release")).toMatchObject({ branch: "release", additions: 1, deletions: 0 });
  expect(f.workspaces.state(task.id)).toMatchObject({ targetBranch: "release", unmerged: true });
  expect(git(f.repo, "branch", "--show-current")).toBe("develop");

  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(log(f.repo, "release")).toEqual(["Fix the login", "Initial"]);
  expect(log(f.repo, "develop")).toEqual(["Initial"]);
  expect(await set("develop")).toMatchObject({ branch: "develop", additions: 0, deletions: 0 });
  expect(f.workspaces.state(task.id)).toMatchObject({ phase: "merged", unmerged: false });
});

test("a worktree task can select and create a target before its first run", async () => {
  const f = setup();
  git(f.repo, "branch", "release");
  const task = f.tasks.create({ projectId: f.projectId, title: "Choose a target", body: "" });
  expect(await f.workspaces.changes(task.id)).toMatchObject({ branch: "develop", additions: 0 });
  expect(await f.workspaces.setBranch(task.id, "release")).toMatchObject({
    branch: "release",
    additions: 0,
    deletions: 0,
  });
  expect(await f.workspaces.createBranch(task.id, "feature/first", "release")).toMatchObject({
    branch: "feature/first",
    additions: 0,
    deletions: 0,
  });
  expect(git(f.repo, "rev-parse", "feature/first")).toBe(git(f.repo, "rev-parse", "release"));
  expect(f.workspaces.folder(task.id)).toBeNull();
  expect(git(f.repo, "branch", "--show-current")).toBe("develop");

  f.tasks.update({ id: task.id, status: "queued" });
  f.dispatcher.tick();
  const { cwd } = (await f.session(1)).request;
  expect(git(cwd, "rev-parse", "HEAD")).toBe(git(f.repo, "rev-parse", "feature/first"));
  expect(f.workspaces.state(task.id).targetBranch).toBe("feature/first");
  await f.finish(task);
});

test("a cleaned worktree can create a target for the next reply without changing its merge history", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  await f.finish(task);
  await f.workspaces.requestMerge(task.id, async () => null);
  expect(await f.settled(task.id)).toMatchObject({ phase: "merged", error: null });
  expect(existsSync(cwd)).toBe(false);
  expect(f.tasks.get(task.id).status).toBe("done");
  const target = "feature/follow-up";
  expect(await f.workspaces.createBranch(task.id, target, "develop")).toMatchObject({
    branch: target,
    additions: 0,
    deletions: 0,
  });
  expect(f.workspaces.state(task.id)).toMatchObject({
    phase: "merged",
    targetBranch: target,
    unmerged: false,
  });
  expect(existsSync(cwd)).toBe(false);
  expect(log(f.repo, target)).toEqual(log(f.repo, "develop"));
  expect(
    f.db
      .prepare("SELECT json_extract(data, '$.baseBranch') AS base FROM artifacts WHERE task_id = ?")
      .get(task.id),
  ).toMatchObject({ base: "develop" });

  await f.handlers["tasks.respond"]!({ id: task.id, message: "Follow up" });
  const resumed = (await f.session(2)).request;
  expect(resumed.cwd).toBe(cwd);
  expect(f.workspaces.state(task.id)).toMatchObject({ phase: "ready", targetBranch: target });
  await f.finish(task);
});

test("creating a merge target branches from the current target without changing either checkout", async () => {
  const f = setup();
  git(f.repo, "branch", "release");
  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  const create = (branch: string, from = "release") =>
    f.workspaces.createBranch(task.id, branch, from);
  await expect(create("new-target")).rejects.toThrow(/Wait for the agent/);
  writeFileSync(join(cwd, "b.txt"), "new\n");
  await f.finish(task);
  await f.workspaces.setBranch(task.id, "release");

  // The current target is neither the checked-out branch nor the task branch and has advanced.
  git(f.repo, "switch", "--quiet", "release");
  writeFileSync(join(f.repo, "release.txt"), "release only\n");
  git(f.repo, "add", ".");
  git(f.repo, "commit", "--quiet", "-m", "Advance release");
  git(f.repo, "switch", "--quiet", "develop");
  writeFileSync(join(f.repo, "a.txt"), "local edits\n");
  const tip = git(cwd, "rev-parse", "HEAD");
  const before = await f.workspaces.changes(task.id);

  await expect(create("new-target", "develop")).rejects.toThrow(/target branch changed/);
  await expect(create("develop")).rejects.toThrow(/already exists/);
  await expect(create("bottleneck/custom")).rejects.toThrow(/reserved/);
  await expect(create("bad name")).rejects.toThrow(/valid Git branch name/);
  expect(f.workspaces.state(task.id).targetBranch).toBe("release");

  const name = "feature/new-target";
  const after = await create(name);
  expect(after).toMatchObject({
    branch: name,
    additions: before.additions,
    deletions: before.deletions,
    conflicts: before.conflicts,
  });
  expect(git(f.repo, "rev-parse", name)).toBe(git(f.repo, "rev-parse", "release"));
  expect(git(f.repo, "branch", "--show-current")).toBe("develop");
  expect(readFileSync(join(f.repo, "a.txt"), "utf8")).toBe("local edits\n");
  expect(git(cwd, "rev-parse", "HEAD")).toBe(tip);
  expect(git(cwd, "status", "--short")).toBe("");
  expect(f.workspaces.state(task.id)).toMatchObject({ targetBranch: name, unmerged: true });

  f.workspaces.merge(task.id);
  await f.landed(task.id);
  expect(log(f.repo, name)).toEqual(["Fix the login", "Advance release", "Initial"]);
  expect(log(f.repo, "release")).toEqual(["Advance release", "Initial"]);
});

test("a merge confirmed for one branch does not go to another", async () => {
  let decide!: (answer: MergeAnswer) => void;
  const asked = new Promise<MergeAnswer>((resolve) => (decide = resolve));
  const f = setup({ confirmMerge: () => asked });
  git(f.repo, "branch", "release");
  const task = f.queue(f.projectId);
  writeFileSync(join((await f.session(1)).request.cwd, "b.txt"), "new\n");
  await f.finish(task);
  const merging = f.handlers["tasks.merge"]!({ id: task.id });
  await f.workspaces.setBranch(task.id, "release");
  decide({ message: "Fix the login" });
  await expect(merging).rejects.toThrow(/Review the merge again/);
  expect(log(f.repo, "release")).toEqual(["Initial"]);
});

test("changing the branch without a worktree switches the project folder safely", async () => {
  const f = setup({ config: { enabled: false } });
  git(f.repo, "switch", "--quiet", "-c", "other");
  writeFileSync(join(f.repo, "a.txt"), "other\n");
  writeFileSync(join(f.repo, "ignored.log"), "tracked\n");
  git(f.repo, "add", ".");
  git(f.repo, "commit", "--quiet", "-m", "Other");
  git(f.repo, "switch", "--quiet", "develop");
  const task = f.tasks.create({ projectId: f.projectId, title: "Here", body: "" });
  const set = (branch: string) => f.workspaces.setBranch(task.id, branch);
  const on = () => git(f.repo, "branch", "--show-current");

  // Another task's agent is using the folder.
  const busy = f.queue(f.projectId, "Busy");
  await f.session(1);
  await expect(set("other")).rejects.toThrow(/working in this folder on “Busy”/);
  await f.finish(busy);

  writeFileSync(join(f.repo, "a.txt"), "mine\n");
  await expect(set("other")).rejects.toThrow(/overwritten/);
  git(f.repo, "checkout", "--quiet", "--", "a.txt");
  writeFileSync(join(f.repo, ".git/info/exclude"), "*.log\n");
  writeFileSync(join(f.repo, "ignored.log"), "local\n");
  await expect(set("other")).rejects.toThrow(/overwritten/);
  expect(readFileSync(join(f.repo, "ignored.log"), "utf8")).toBe("local\n");
  rmSync(join(f.repo, "ignored.log"));
  expect(on()).toBe("develop");

  writeFileSync(join(f.repo, "new.txt"), "1\n");
  const switched = set("other");
  while (!f.workspaces.busy(task.id)) await new Promise(setImmediate);
  // Nothing may start in the folder until the switch ends.
  const next = f.queue(f.projectId, "Next");
  expect(f.sessions).toHaveLength(1);
  await switched;
  expect(on()).toBe("other");
  expect(await f.workspaces.changes(task.id)).toMatchObject({ branch: "other", additions: 1 });
  f.dispatcher.tick();
  await f.session(2);
  await f.finish(next);
});

test("a fork gets its own worktree with the original's work up to its response", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  const original = (await f.session(1)).request.cwd;
  writeFileSync(join(original, "first.txt"), "first\n");
  await f.finish(task);
  const response = f.events(task.id, "run.exited")[0]!;
  await f.handlers["tasks.respond"]!({ id: task.id, message: "More" });
  await f.session(2);
  writeFileSync(join(original, "second.txt"), "second\n");
  await f.finish(task);

  const { task: made } = await f.handlers["tasks.create"]!({
    projectId: f.projectId,
    title: "Another way",
    body: "Another way",
    forkedFrom: { taskId: task.id, eventId: response.id },
  });
  await f.handlers["tasks.update"]!({ id: made.id, status: "queued" });
  const { cwd } = (await f.session(3)).request;
  expect(cwd).not.toBe(original);
  expect(existsSync(join(cwd, "first.txt"))).toBe(true);
  expect(existsSync(join(cwd, "second.txt"))).toBe(false);
  // That work is unmerged in the fork too, even if its own turn changes nothing.
  await f.finish(f.tasks.get(made.id));
  expect(f.workspaces.state(made.id)).toMatchObject({ targetBranch: "develop", unmerged: true });
  await f.handlers["tasks.merge"]!({ id: made.id });
  await f.landed(made.id);
  expect(existsSync(join(f.repo, "first.txt"))).toBe(true);
  expect(existsSync(join(f.repo, "second.txt"))).toBe(false);
  expect(existsSync(join(original, "second.txt"))).toBe(true);
  expect(f.report).not.toHaveBeenCalled();
});

test("a fork of merged work starts from the target branch", async () => {
  const f = setup();
  const task = f.queue(f.projectId);
  writeFileSync(join((await f.session(1)).request.cwd, "first.txt"), "first\n");
  await f.finish(task);
  const response = f.events(task.id, "run.exited")[0]!;
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  const { task: made } = await f.handlers["tasks.create"]!({
    projectId: f.projectId,
    title: "Another way",
    body: "Another way",
    forkedFrom: { taskId: task.id, eventId: response.id },
  });
  await f.handlers["tasks.update"]!({ id: made.id, status: "queued" });
  const { cwd } = (await f.session(2)).request;
  expect(log(cwd)).toEqual(log(f.repo));
  expect(f.events(made.id, "workspace.committed")).toEqual([]);
  await f.finish(f.tasks.get(made.id));
});

test("a fork that joins an epic starts from the epic's branch", async () => {
  const f = setup({ config: { enabled: false } });
  const epic = f.epic(f.projectId);
  await f.workspaces.setEpicBranch(epic.id, "epic/checkout");
  // The original worked in the project folder, but the epic's tasks need worktrees.
  const task = f.queue(f.projectId);
  await f.session(1);
  await f.finish(task);
  const plain = f.events(task.id, "run.exited")[0]!;
  const other = f.tasks.create({ projectId: f.projectId, title: "Other", body: "Other" });
  f.settings.update({
    scope: "project",
    projectId: f.projectId,
    key: taskWorktreeKey(other.id),
    value: true,
  });
  await f.handlers["tasks.update"]!({ id: other.id, status: "queued" });
  writeFileSync(join((await f.session(2)).request.cwd, "other.txt"), "1\n");
  await f.finish(other);
  const worktree = f.events(other.id, "run.exited")[0]!;

  let count = 2;
  for (const response of [plain, worktree]) {
    const { task: made } = await f.handlers["tasks.create"]!({
      projectId: f.projectId,
      title: "Another way",
      body: "Another way",
      forkedFrom: { taskId: response.taskId, eventId: response.id },
    });
    await f.join(f.tasks.get(made.id), epic.id);
    await f.handlers["tasks.update"]!({ id: made.id, status: "queued" });
    const { cwd } = (await f.session(++count)).request;
    expect(f.workspaces.state(made.id)).toMatchObject({
      worktree: true,
      targetBranch: "epic/checkout",
    });
    // The original's commits belong on develop.
    expect(existsSync(join(cwd, "other.txt"))).toBe(false);
    await f.finish(f.tasks.get(made.id));
  }
});

test("an epic's tasks start from its branch and merge into it", async () => {
  const f = setup({ config: { enabled: false } });
  const epic = f.epic(f.projectId);
  expect(await f.workspaces.setEpicBranch(epic.id, "epic/checkout")).toMatchObject({
    branch: "epic/checkout",
  });
  expect(git(f.repo, "branch", "--show-current")).toBe("develop");

  // The project's own tasks don't use worktrees, but these must.
  const first = f.queueIn(epic, "First");
  expect(f.workspaces.state(first.id)).toMatchObject({
    worktree: true,
    targetBranch: "epic/checkout",
  });
  writeFileSync(join((await f.session(1)).request.cwd, "first.txt"), "1\n");
  await f.finish(first);
  await f.handlers["tasks.merge"]!({ id: first.id });
  await f.landed(first.id);
  expect(log(f.repo, "epic/checkout")).toEqual(["First", "Initial"]);
  expect(log(f.repo)).toEqual(["Initial"]);

  const second = f.queueIn(epic, "Second");
  const { cwd } = (await f.session(2)).request;
  expect(existsSync(join(cwd, "first.txt"))).toBe(true);
  await f.finish(second);

  // Without the branch, tasks follow the project again, and Git keeps it.
  expect(await f.workspaces.setEpicBranch(epic.id, null)).not.toHaveProperty("branch");
  const third = f.tasks.create({ projectId: f.projectId, title: "Third", body: "" });
  await f.join(third, epic.id);
  expect(f.workspaces.state(third.id)).toMatchObject({ worktree: false, targetBranch: null });
  expect(f.target(second)).toBe("epic/checkout");
  expect(log(f.repo, "epic/checkout")).toHaveLength(2);
});

test("giving an epic a branch moves the tasks already in it, even while an agent works", async () => {
  const f = setup();
  git(f.repo, "branch", "release");
  const epic = f.epic(f.projectId);
  const saved = f.queueIn(epic, "Saved");
  writeFileSync(join((await f.session(1)).request.cwd, "saved.txt"), "1\n");
  await f.finish(saved);
  const running = f.queueIn(epic, "Running");
  const { cwd } = (await f.session(2)).request;
  const waiting = f.tasks.create({ projectId: f.projectId, title: "Waiting", body: "" });
  await f.join(waiting, epic.id);
  await f.workspaces.setBranch(waiting.id, "release");
  const outside = f.queue(f.projectId, "Outside");
  await f.session(3);
  await f.finish(outside);

  await f.workspaces.setEpicBranch(epic.id, "epic/checkout");
  await wait(() => {
    for (const task of [saved, running, waiting]) expect(f.target(task)).toBe("epic/checkout");
  });
  expect(f.target(outside)).toBe("develop");

  await f.join(outside, epic.id);
  await wait(() => expect(f.target(outside)).toBe("epic/checkout"));

  writeFileSync(join(cwd, "running.txt"), "1\n");
  f.sessions[1]!.finish();
  await wait(() => expect(f.tasks.get(running.id).status).toBe("pending_approval"));
  for (const task of [saved, running]) {
    await f.handlers["tasks.merge"]!({ id: task.id });
    await f.landed(task.id);
  }
  expect(log(f.repo, "epic/checkout")).toEqual(["Running", "Saved", "Initial"]);
  expect(log(f.repo)).toEqual(["Initial"]);
});

test("a task whose changes conflict with its epic's branch keeps its target and says so", async () => {
  const f = setup();
  git(f.repo, "switch", "--quiet", "-c", "epic/checkout");
  writeFileSync(join(f.repo, "a.txt"), "epic\n");
  git(f.repo, "commit", "--quiet", "-am", "Epic");
  git(f.repo, "switch", "--quiet", "develop");
  writeFileSync(join(f.repo, "b.txt"), "develop\n");
  git(f.repo, "add", ".");
  git(f.repo, "commit", "--quiet", "-m", "Develop");
  const epic = f.epic(f.projectId);
  const task = f.queueIn(epic);
  writeFileSync(join((await f.session(1)).request.cwd, "a.txt"), "task\n");
  await f.finish(task);

  // An existing branch is used as it is.
  await f.workspaces.setEpicBranch(epic.id, "epic/checkout");
  expect(log(f.repo, "epic/checkout")).toEqual(["Epic", "Initial"]);
  await wait(() => expect(f.events(task.id, "workspace.target_kept")).toHaveLength(1));
  expect(f.workspaces.state(task.id)).toMatchObject({
    targetBranch: "develop",
    error: expect.stringMatching(
      /still merges into develop.*conflicts in 1 file: a\.txt/,
    ) as string,
  });
  // The user can still move it, and that settles the problem.
  await f.workspaces.setBranch(task.id, "epic/checkout", { resolveConflicts: true });
  expect(f.target(task)).toBe("epic/checkout");
});

test("renaming an epic's branch carries every task and epic that uses it", async () => {
  const f = setup();
  const [epic, sibling] = [f.epic(f.projectId), f.epic(f.projectId, "Sibling")];
  await f.workspaces.setEpicBranch(epic.id, "epic/old");
  await f.workspaces.setEpicBranch(sibling.id, "epic/old");
  const merged = f.queueIn(epic, "Merged");
  writeFileSync(join((await f.session(1)).request.cwd, "merged.txt"), "1\n");
  await f.finish(merged);
  await f.handlers["tasks.merge"]!({ id: merged.id });
  await f.landed(merged.id);
  const open = f.queueIn(epic, "Open");
  writeFileSync(join((await f.session(2)).request.cwd, "open.txt"), "1\n");
  await f.finish(open);
  const chosen = f.tasks.create({ projectId: f.projectId, title: "Chosen", body: "" });
  await f.workspaces.setBranch(chosen.id, "epic/old");
  const elsewhere = f.queueIn(epic, "Elsewhere");
  await f.session(3);
  await f.finish(elsewhere);
  await f.workspaces.setBranch(elsewhere.id, "develop");
  git(f.repo, "switch", "--quiet", "epic/old");
  const tip = git(f.repo, "rev-parse", "HEAD");

  await expect(f.workspaces.setEpicBranch(epic.id, "develop")).rejects.toThrow(
    /already has a branch named develop/,
  );
  await expect(f.workspaces.setEpicBranch(epic.id, "bad..name")).rejects.toThrow(/not a valid/);
  await expect(f.workspaces.setEpicBranch(epic.id, "bottleneck/x")).rejects.toThrow(/reserved/);
  expect(git(f.repo, "rev-parse", "epic/old")).toBe(tip);

  await f.workspaces.setEpicBranch(epic.id, "epic/new");
  expect(git(f.repo, "branch", "--list", "epic/*", "--format=%(refname:short)")).toBe("epic/new");
  expect(git(f.repo, "branch", "--show-current")).toBe("epic/new");
  expect(git(f.repo, "rev-parse", "epic/new")).toBe(tip);
  const { epics } = (await f.handlers["epics.list"]!({})) as { epics: Epic[] };
  expect(epics.map(({ branch }) => branch)).toEqual(["epic/new", "epic/new"]);
  for (const task of [merged, open, chosen]) expect(f.target(task)).toBe("epic/new");
  expect(f.target(elsewhere)).toBe("develop");

  await f.handlers["tasks.merge"]!({ id: open.id });
  await f.landed(open.id);
  expect(log(f.repo, "epic/new")).toEqual(["Open", "Merged", "Initial"]);
});

test("an epic's branch covers extra directories, and one refusal renames none", async () => {
  const f = setup();
  const api = addDirectory(f, "api");
  const epic = f.epic(f.projectId);
  await f.workspaces.setEpicBranch(epic.id, "epic/old");
  const task = f.queueIn(epic);
  const { cwd } = (await f.session(1)).request;
  writeFileSync(join(cwd, "..", "api", "new.txt"), "1\n");
  await f.finish(task);

  git(api, "branch", "epic/taken");
  await expect(f.workspaces.setEpicBranch(epic.id, "epic/taken")).rejects.toThrow(/^api already/);
  expect(git(f.repo, "branch", "--list", "epic/*", "--format=%(refname:short)")).toBe("epic/old");

  await f.workspaces.setEpicBranch(epic.id, "epic/new");
  expect(f.workspaces.state(task.id).directories.map((entry) => entry.targetBranch)).toEqual([
    "epic/new",
    "epic/new",
  ]);
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(log(api, "epic/new")).toEqual(["Fix the login", "Initial"]);
  expect(log(api)).toEqual(["Initial"]);
});

test("a folder outside Git can't give an epic a branch", async () => {
  const f = setup({ repo: false });
  const epic = f.epic(f.projectId);
  await expect(f.workspaces.setEpicBranch(epic.id, "epic/x")).rejects.toThrow(/not a Git repo/);
});

test("a new epic branch starts from each directory's default branch, not its checkout", async () => {
  const f = setup();
  const api = addDirectory(f, "api", "trunk");
  // One default is named by the remote; the other is only the conventional name.
  git(api, "update-ref", "refs/remotes/origin/trunk", "trunk");
  git(api, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  git(f.repo, "branch", "main");
  for (const folder of [f.repo, api]) {
    git(folder, "switch", "--quiet", "-c", "feature");
    git(folder, "commit", "--quiet", "--allow-empty", "-m", "Unrelated");
  }
  const epic = f.epic(f.projectId);
  await f.workspaces.setEpicBranch(epic.id, "epic/checkout");
  for (const folder of [f.repo, api]) {
    expect(log(folder, "epic/checkout")).toEqual(["Initial"]);
    expect(git(folder, "branch", "--show-current")).toBe("feature");
  }

  // A task that finds it deleted creates it from the same place.
  for (const folder of [f.repo, api]) git(folder, "branch", "-D", "epic/checkout");
  const task = f.queueIn(epic);
  await f.session(1);
  for (const folder of [f.repo, api]) expect(log(folder, "epic/checkout")).toEqual(["Initial"]);
  await f.finish(task);
});

test("a new epic branch starts from the default branch in the project's settings", async () => {
  const f = setup();
  git(f.repo, "branch", "main");
  git(f.repo, "switch", "--quiet", "-c", "next");
  git(f.repo, "commit", "--quiet", "--allow-empty", "-m", "Next");
  // Only the remote still has it.
  git(f.repo, "update-ref", "refs/remotes/origin/next", "next");
  git(f.repo, "switch", "--quiet", "develop");
  git(f.repo, "branch", "-D", "next");
  const setDefault = (name: string) =>
    f.db.prepare("UPDATE projects SET default_branch = ? WHERE id = ?").run(name, f.projectId);
  const epic = f.epic(f.projectId);

  setDefault("gone");
  await expect(f.workspaces.setEpicBranch(epic.id, "epic/x")).rejects.toThrow(
    /repo has no branch named gone.*My Repo/,
  );
  expect(git(f.repo, "branch", "--list", "epic/*")).toBe("");

  setDefault("next");
  await f.workspaces.setEpicBranch(epic.id, "epic/x");
  expect(log(f.repo, "epic/x")).toEqual(["Next", "Initial"]);
});

test("each directory's own default branch applies to epics and to tasks without one", async () => {
  const f = setup({ config: { directories: { api: { defaultBranch: "main" } } } });
  const api = addDirectory(f, "api");
  // The remote's default has a commit that main lacks, and is checked out.
  git(api, "switch", "--quiet", "-c", "develop");
  git(api, "commit", "--quiet", "--allow-empty", "-m", "Unreleased");
  git(api, "update-ref", "refs/remotes/origin/develop", "develop");
  git(api, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
  expect(await f.workspaces.defaultBranches(f.projectId, [api])).toEqual([
    { path: f.repo, chosen: null, detected: "develop" },
    { path: api, chosen: "main", detected: "develop" },
  ]);

  await f.workspaces.setEpicBranch(f.epic(f.projectId).id, "epic/x");
  expect(log(api, "epic/x")).toEqual(["Initial"]);

  const task = f.queue(f.projectId);
  const { cwd } = (await f.session(1)).request;
  expect(f.workspaces.state(task.id).directories.map((entry) => entry.targetBranch)).toEqual([
    "develop",
    "main",
  ]);
  writeFileSync(join(cwd, "..", "api", "README.md"), "agent\n");
  await f.finish(task);
  await f.handlers["tasks.merge"]!({ id: task.id });
  await f.landed(task.id);
  expect(log(api, "main")).toEqual(["Fix the login", "Initial"]);
  expect(log(api, "develop")).toEqual(["Unreleased", "Initial"]);
});

test("a draft lists the branch of every directory it will get a worktree for", async () => {
  const f = setup({ config: { directories: { api: { defaultBranch: "main" } } } });
  const api = addDirectory(f, "api");
  git(api, "branch", "release");
  git(api, "switch", "--quiet", "-c", "feature");
  const web = addDirectory(f, "web", "trunk");
  const plain = join(f.parent, "plain");
  mkdirSync(plain);
  f.db
    .prepare("UPDATE project_device_local SET extra_directory_paths = ?")
    .run(JSON.stringify([api, web, plain]));
  const task = f.tasks.create({ projectId: f.projectId, title: "Later", body: "" });
  const targets = async () =>
    (await f.workspaces.changes(task.id)).directories.map(({ directory, branch }) => [
      directory,
      branch,
    ]);
  expect(await targets()).toEqual([
    [null, "develop"],
    ["api", "main"],
    ["web", "trunk"],
  ]);

  // Each can be changed before the worktrees exist.
  const input = { id: task.id, directory: "api" };
  expect((await f.handlers["tasks.branches"]!(input)).branches.sort()).toEqual([
    "feature",
    "main",
    "release",
  ]);
  await f.workspaces.setBranch(task.id, "release", { directory: "api" });
  await f.workspaces.createBranch(task.id, "next", "trunk", "web");
  await expect(f.workspaces.setBranch(task.id, "main", { directory: "plain" })).rejects.toThrow(
    /no worktree for a directory named plain/,
  );
  const chosen = [
    [null, "develop"],
    ["api", "release"],
    ["web", "next"],
  ];
  expect(await targets()).toEqual(chosen);

  f.tasks.update({ id: task.id, status: "queued" });
  f.dispatcher.tick();
  await f.session(1);
  expect(await targets()).toEqual(chosen);
  await f.finish(task);
});

test("a draft in the project folder lists no directories", async () => {
  const f = setup({ config: { enabled: false } });
  addDirectory(f, "api");
  const task = f.tasks.create({ projectId: f.projectId, title: "Later", body: "" });
  expect(await f.workspaces.changes(task.id)).toMatchObject({ branch: "develop", directories: [] });
});

test("a task starts from the project's default branch, made from the remote's if needed", async () => {
  const f = setup();
  const setDefault = (name: string) =>
    f.db.prepare("UPDATE projects SET default_branch = ? WHERE id = ?").run(name, f.projectId);
  setDefault("gone");
  const refused = f.queue(f.projectId);
  await wait(() => expect(f.tasks.get(refused.id).status).toBe("needs_input"));
  expect(f.messages(refused.id).join("\n")).toMatch(/repo has no branch named gone.*My Repo/);

  git(f.repo, "update-ref", "refs/remotes/origin/main", "develop");
  git(f.repo, "commit", "--quiet", "--allow-empty", "-m", "Later");
  setDefault("origin/main");
  const draft = f.tasks.create({ projectId: f.projectId, title: "Draft", body: "" });
  expect(f.target(draft)).toBe("origin/main");
  const task = f.queue(f.projectId);
  await f.session(1);
  expect(f.target(task)).toBe("main");
  expect(log(f.repo, "main")).toEqual(["Initial"]);
  expect(git(f.repo, "branch", "--show-current")).toBe("develop");
  await f.finish(task);
});
