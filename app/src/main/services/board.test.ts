import type { WorkspaceState } from "#api";
import {
  BOARD_COLUMN_IDS as ids,
  DEFAULT_WORKFLOW_ID,
  uuidv7,
  type BoardLayout,
  type Task,
} from "#schema";
import { afterEach, expect, test, vi } from "vitest";

import {
  boardLayoutKey,
  presetLayout,
  resolveColumn,
  standardLayout,
  type TurnOutcome,
} from "../../shared/board-layout.js";
import { projectGroupsSetting } from "../../shared/project-groups.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createExecutionStore } from "../execution/store.js";
import { createEventsRepository } from "../repositories/events.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createBoardService } from "./board.js";
import { createSettingsService } from "./settings.js";
import { createTaskRepliesService } from "./task-replies.js";
import { createTasksService } from "./tasks.js";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function setup(layout?: BoardLayout, db = openDatabase(":memory:"), now = Date.now) {
  if (!databases.includes(db)) databases.push(db);
  migrate(db, migrations);
  const deviceId = getOrCreateDeviceId(db);
  const tasks = createTasksService(db, deviceId, now);
  const settings = createSettingsService(db, deviceId);
  const replies = createTaskRepliesService(db, deviceId, tasks, now);
  const board = createBoardService(db, deviceId, settings, tasks, replies);
  const store = createExecutionStore(
    db,
    deviceId,
    tasks,
    settings,
    now,
    undefined,
    null,
    board.agentFinished,
  );
  const events = createEventsRepository(db);
  const at = Date.now();
  const projectId = uuidv7();
  createProjectsRepository(db).insert(
    {
      id: projectId,
      name: "Repo",
      defaultBranch: null,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
      deviceId,
    },
    { projectId, deviceId, repoPath: "/repo", extraDirectoryPaths: [], updatedAt: at },
  );
  if (layout) board.save({ layout, moves: [] });
  const columnOf = (task: Task) => {
    const { layout: main, workflows, projectWorkflows } = board.get();
    const id = projectWorkflows[task.projectId];
    const { layout } = workflows.find((item) => item.id === id) ?? { layout: main };
    return resolveColumn(layout, tasks.get(task.id)).name;
  };
  /** Runs a queued task's agent to the end, and returns what it was asked. */
  function runAgent(task: Task, ok = true, outcome?: TurnOutcome, failure = "No") {
    const { run, request } = store.start(tasks.get(task.id));
    store.event(run.id, { kind: "run.session", message: "Started", sessionId: "session" });
    const message = ok ? "Finished." : failure;
    store.finish(run.id, { ok, cancelled: false, message }, false, outcome);
    return { prompt: request.prompt, status: tasks.get(task.id).status };
  }
  const create = (inProject = projectId) =>
    tasks.create({ projectId: inProject, title: "Task", body: "Build it", provider: "codex" });
  function addProject(name: string) {
    const id = uuidv7();
    const record = { createdAt: at, updatedAt: at, deletedAt: null, deviceId };
    createProjectsRepository(db).insert(
      { id, name, defaultBranch: null, ...record },
      { projectId: id, deviceId, repoPath: "/repo", extraDirectoryPaths: [], updatedAt: at },
    );
    return id;
  }
  /** Puts projects in a new group. */
  function group(...projectIds: string[]) {
    const id = uuidv7();
    const groups = [{ id, name: "Group", projectIds }];
    settings.update({ ...projectGroupsSetting, value: { groups } });
    return id;
  }
  const kinds = (task: Task) =>
    events.list({ taskId: task.id, limit: 500 }).map(({ kind }) => kind);
  return {
    db,
    board,
    tasks,
    settings,
    replies,
    store,
    events,
    projectId,
    create,
    addProject,
    group,
    columnOf,
    runAgent,
    kinds,
  };
}

/** A board with an extra QA column after Review. */
function withQa(changes: Partial<BoardLayout["columns"][number]> = {}) {
  const id = uuidv7();
  const review = standardLayout.columns.find((item) => item.id === ids.review)!;
  const columns = standardLayout.columns.flatMap((item) =>
    item.id === ids.review ? [item, { ...review, id, name: "QA", ...changes }] : [item],
  );
  return { id, layout: { ...standardLayout, columns } };
}

test("cards follow their status on the standard board, and store no placement", async () => {
  const { board, create, columnOf, runAgent, tasks } = setup();
  const task = create();
  expect(columnOf(task)).toBe("Drafts");
  await board.move({ id: task.id, columnId: ids.working });
  expect(tasks.get(task.id).status).toBe("queued");
  expect(columnOf(task)).toBe("Queued");
  expect(runAgent(task).status).toBe("pending_approval");
  expect(columnOf(task)).toBe("Review");
  await board.move({ id: task.id, columnId: ids.done });
  expect(tasks.get(task.id)).toMatchObject({ status: "done" });
  expect(tasks.get(task.id)).not.toHaveProperty("placement");
});

test("moving a card doesn't change what its agent is doing", async () => {
  const { id, layout } = withQa();
  const { board, create, columnOf, tasks, store } = setup(layout);
  const task = create();
  tasks.update({ id: task.id, status: "queued" });
  store.start(tasks.get(task.id));
  await board.move({ id: task.id, columnId: id });
  expect(tasks.get(task.id).status).toBe("working");
  expect(columnOf(task)).toBe("QA");
  // It is already running, so there is nothing to queue.
  await board.move({ id: task.id, columnId: ids.queued });
  expect(columnOf(task)).toBe("QA");
  await board.move({ id: task.id, columnId: ids.drafts });
  expect(tasks.get(task.id).status).toBe("draft");
  expect(columnOf(task)).toBe("Drafts");
});

test("a card's time follows its conversation, not its column", async () => {
  const { id, layout } = withQa();
  let clock = Date.now();
  const { board, create, tasks, store, replies } = setup(layout, undefined, () => clock);
  const task = create();
  const updatedAt = () => tasks.get(task.id).updatedAt;
  /** Whether doing this an hour later counts as activity. */
  async function counts(work: () => unknown) {
    clock += 3_600_000;
    await work();
    return updatedAt() >= clock;
  }
  const move = (columnId: string) => () => board.move({ id: task.id, columnId });

  expect(await counts(move(id))).toBe(false);
  expect(await counts(move(ids.done))).toBe(false);
  expect(await counts(move(ids.drafts))).toBe(false);
  expect(await counts(move(ids.working))).toBe(true);
  const { run } = store.start(tasks.get(task.id));
  expect(await counts(move(id))).toBe(false);
  expect(await counts(() => replies.submit({ id: task.id, message: "Also this" }))).toBe(true);
  expect(await counts(() => store.waiting(run.id, true))).toBe(true);
  expect(await counts(() => store.waiting(run.id, true))).toBe(true);
  expect(await counts(() => store.waiting(run.id, false))).toBe(true);
  expect(await counts(move(ids.drafts))).toBe(true);
  const cancelled = { ok: false, cancelled: true, message: "Stopped" };
  expect(await counts(() => store.finish(run.id, cancelled))).toBe(true);
});

test("reopens done cards and settles stopped ones", async () => {
  const { id, layout } = withQa();
  const { board, create, columnOf, runAgent, tasks } = setup(layout);
  const task = create();
  await board.move({ id: task.id, columnId: ids.done });
  await board.move({ id: task.id, columnId: id });
  expect(tasks.get(task.id).status).toBe("draft");
  tasks.update({ id: task.id, status: "queued" });
  runAgent(task, false);
  expect(columnOf(task)).toBe("Needs input");
  await board.move({ id: task.id, columnId: id });
  expect(tasks.get(task.id)).toMatchObject({ status: "pending_approval", needsInputReason: null });
  expect(columnOf(task)).toBe("QA");
});

test("an agent review runs once, then waits for the user", async () => {
  const layout = presetLayout("agentReview", uuidv7);
  const review = layout.columns.find(({ name }) => name === "Agent review")!;
  const { board, create, columnOf, runAgent, tasks, replies, db, events } = setup(layout);
  const task = create();
  await board.move({ id: task.id, columnId: ids.queued });
  // The work isn't ready to look at until its review ends.
  expect(runAgent(task)).toEqual({ prompt: "Build it", status: "queued" });
  expect(tasks.get(task.id).status).toBe("queued");
  expect(columnOf(task)).toBe("Agent review");

  // Restarting the app in the middle doesn't start it over.
  const again = setup(undefined, db);
  expect(again.columnOf(task)).toBe("Agent review");
  const second = runAgent(task);
  expect(second.prompt).toBe(review.arrival.action === "run" ? review.arrival.instructions : "");
  expect(second.status).toBe("pending_approval");
  expect(columnOf(task)).toBe("Review");

  const sent = events
    .list({ taskId: task.id, limit: 500 })
    .filter(({ kind }) => kind === "user.message");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.data).toEqual({ boardColumnId: review.id, boardColumn: "Agent review" });

  // The user's reply starts a new round.
  replies.submit({ id: task.id, message: "Also handle errors" });
  expect(columnOf(task)).toBe("Queued");
  runAgent(task);
  expect(columnOf(task)).toBe("Agent review");
});

test("a column never runs an agent twice without the user", () => {
  const layout = presetLayout("agentReview", uuidv7);
  const { create, columnOf, runAgent, tasks, kinds } = setup(layout);
  const task = create();
  tasks.update({ id: task.id, status: "queued" });
  runAgent(task);
  runAgent(task);
  // Something queued the task again without the user replying to it or moving it.
  tasks.update({ id: task.id, status: "queued" });
  expect(runAgent(task).status).toBe("pending_approval");
  expect(columnOf(task)).toBe("Agent review");
  expect(tasks.get(task.id).status).toBe("pending_approval");
  expect(kinds(task)).toContain("board.notice");
});

test("a failed or stopped agent never moves its card on", () => {
  const { create, columnOf, runAgent, tasks } = setup(presetLayout("agentReview", uuidv7));
  const task = create();
  tasks.update({ id: task.id, status: "queued" });
  expect(runAgent(task, false).status).toBe("needs_input");
  expect(columnOf(task)).toBe("Needs input");
  expect(tasks.get(task.id).status).toBe("needs_input");
});

test("finished cards go to the column for what their agent left", () => {
  const { create, columnOf, runAgent, tasks, replies } = setup(
    presetLayout("separateMerges", uuidv7),
  );
  const [changed, answered] = [create(), create()];
  for (const task of [changed, answered]) tasks.update({ id: task.id, status: "queued" });
  expect(runAgent(changed, true, { unmerged: true, folderChanged: null }).status).toBe(
    "pending_approval",
  );
  runAgent(answered, true, { unmerged: false, folderChanged: false });
  expect(columnOf(changed)).toBe("Ready to merge");
  expect(columnOf(answered)).toBe("Review");
  // Each turn is checked again.
  replies.submit({ id: changed.id, message: "Undo that" });
  expect(columnOf(changed)).toBe("Queued");
  runAgent(changed, true, { unmerged: false, folderChanged: null });
  expect(columnOf(changed)).toBe("Review");
});

test("a rule can hand only some finished cards to another agent", () => {
  const preset = presetLayout("agentReview", uuidv7);
  const review = preset.columns.find(({ name }) => name === "Agent review")!;
  const columns = preset.columns.map((item) =>
    item.id === ids.working
      ? {
          ...item,
          whenFinished: null,
          finishRules: [{ when: { kind: "merge", unmerged: true } as const, to: review.id }],
        }
      : item,
  );
  const { create, columnOf, runAgent, tasks } = setup({ ...preset, columns });
  const [changed, answered] = [create(), create()];
  for (const task of [changed, answered]) tasks.update({ id: task.id, status: "queued" });
  runAgent(answered, true, { unmerged: false, folderChanged: false });
  expect(columnOf(answered)).toBe("Review");
  expect(runAgent(changed, true, { unmerged: true, folderChanged: null }).status).toBe("queued");
  expect(tasks.get(changed.id).status).toBe("queued");
  expect(columnOf(changed)).toBe("Agent review");
  runAgent(changed, true, { unmerged: true, folderChanged: null });
  expect(columnOf(changed)).toBe("Review");
});

test("cards that need input go to the column for the reason, and stay stopped when moved between them", async () => {
  const { id, layout } = withQa({ name: "Sign in" });
  const columns = layout.columns.map((item) =>
    item.id === ids.working
      ? {
          ...item,
          needsInputRules: [{ when: { kind: "reason", reason: "auth" } as const, to: id }],
        }
      : item,
  );
  const { board, create, columnOf, runAgent, tasks, replies } = setup({ ...layout, columns });
  const [locked, asking] = [create(), create()];
  for (const task of [locked, asking]) tasks.update({ id: task.id, status: "queued" });
  runAgent(locked, false, undefined, "Not logged in");
  runAgent(asking, false);
  expect(columnOf(locked)).toBe("Sign in");
  expect(columnOf(asking)).toBe("Needs input");
  await board.move({ id: asking.id, columnId: id });
  expect(columnOf(asking)).toBe("Sign in");
  expect(tasks.get(asking.id)).toMatchObject({
    status: "needs_input",
    needsInputReason: "question",
  });
  replies.submit({ id: locked.id, message: "Signed in" });
  expect(columnOf(locked)).toBe("Queued");
  await board.move({ id: asking.id, columnId: ids.review });
  expect(tasks.get(asking.id).status).toBe("pending_approval");
});

test("moving a card sends the column's instructions to a task that has run", async () => {
  const layout = presetLayout("agentReview", uuidv7);
  const review = layout.columns.find(({ name }) => name === "Agent review")!;
  const { board, create, columnOf, runAgent, kinds } = setup(layout);
  const fresh = create();
  await board.move({ id: fresh.id, columnId: review.id });
  expect(columnOf(fresh)).toBe("Agent review");
  expect(kinds(fresh)).not.toContain("user.message");
  expect(runAgent(fresh).prompt).toBe("Build it");
  expect(columnOf(fresh)).toBe("Review");
  await board.move({ id: fresh.id, columnId: review.id });
  expect(runAgent(fresh).prompt).toContain("Review the changes you made");
  expect(columnOf(fresh)).toBe("Review");
});

test("a move that can't start its agent leaves the card alone", async () => {
  const { board, create, columnOf, tasks } = setup();
  const task = create();
  const permissions = { get: () => ({ requests: [{}] }) };
  await expect(board.move({ id: task.id, columnId: ids.queued }, { permissions })).rejects.toThrow(
    "Resolve the pending permission request",
  );
  const update = vi.spyOn(tasks, "update").mockImplementation(() => {
    throw new Error("No agent");
  });
  await expect(board.move({ id: task.id, columnId: ids.queued })).rejects.toThrow("No agent");
  update.mockRestore();
  expect(tasks.get(task.id)).toEqual(task);
  expect(columnOf(task)).toBe("Drafts");
  await expect(board.move({ id: task.id, columnId: uuidv7() })).rejects.toThrow("no longer");
});

test("marking a task done never merges, and never deletes unmerged work by surprise", async () => {
  const { board, create, columnOf, tasks } = setup();
  const task = create();
  tasks.update({ id: task.id, status: "pending_approval" });
  const ready = { phase: "ready", unmerged: true, error: null } as WorkspaceState;
  const workspaces = {
    state: () => ready,
    merge: vi.fn(),
    finishEmpty: vi.fn(async () => false),
    discard: vi.fn(),
  };
  const done = { id: task.id, columnId: ids.done };
  await expect(board.move(done, { workspaces })).rejects.toThrow("unmerged changes");
  // Nothing can check a worktree that isn't ready, so its last known state decides.
  const stuck = { ...workspaces, state: () => ({ ...ready, phase: "none" }) as WorkspaceState };
  await expect(board.move(done, { workspaces: stuck })).rejects.toThrow("unmerged changes");
  expect(workspaces.finishEmpty).toHaveBeenCalledOnce();
  expect(workspaces.discard).not.toHaveBeenCalled();
  expect(columnOf(task)).toBe("Review");

  await board.move({ ...done, discardUnmerged: true }, { workspaces });
  expect(workspaces.discard).toHaveBeenCalledWith(task.id);
  expect(workspaces.merge).not.toHaveBeenCalled();
  expect(tasks.get(task.id).status).toBe("done");
});

test("a merge button moves its card only once the changes land", async () => {
  const { id: qa, layout } = withQa();
  const { board, create, columnOf, tasks } = setup(layout);
  const merging = { phase: "merging", unmerged: true, error: null } as WorkspaceState;
  let land = () => {};
  const workspaces = {
    state: () => merging,
    merge: vi.fn((_id: string, onLanded: () => void) => {
      land = onLanded;
      return Promise.resolve(merging);
    }),
    finishEmpty: vi.fn(),
    discard: vi.fn(),
  };
  const mergeTo = async (columnId: string) => {
    const task = create();
    tasks.update({ id: task.id, status: "pending_approval" });
    const input = { id: task.id, columnId, action: "merge" } as const;
    expect(await board.move(input, { workspaces })).toBe(merging);
    expect(columnOf(task)).toBe("Review");
    return task;
  };
  for (const [columnId, name, status] of [
    [qa, "QA", "pending_approval"],
    [ids.review, "Review", "pending_approval"],
    [ids.done, "Done", "done"],
    // Its agent doesn't start: the button merges, whatever the column does.
    [ids.working, "Working", "pending_approval"],
  ] as const) {
    const task = await mergeTo(columnId);
    land();
    expect(columnOf(task)).toBe(name);
    expect(tasks.get(task.id).status).toBe(status);
  }

  // The column can be removed while the merge runs.
  const task = await mergeTo(qa);
  board.save({ layout: standardLayout, moves: [{ from: qa, to: ids.review }] });
  land();
  expect(columnOf(task)).toBe("Review");
  await expect(board.move({ id: task.id, columnId: ids.review, action: "merge" })).rejects.toThrow(
    "no worktree",
  );
});

test("a button does its own action instead of its column's", async () => {
  const { id: qa, layout } = withQa();
  const { board, create, columnOf, runAgent, tasks } = setup(layout);
  const task = create();
  const press = (action: "run" | "none" | "stop" | "finish", columnId: string) =>
    board.move({ id: task.id, columnId, action });
  await press("none", ids.queued);
  expect(columnOf(task)).toBe("Queued");
  expect(tasks.get(task.id).status).toBe("draft");
  // It waits in QA, which runs nothing itself, and then goes where the board sends it.
  await press("run", qa);
  expect(columnOf(task)).toBe("QA");
  expect(tasks.get(task.id).status).toBe("queued");
  runAgent(task);
  expect(columnOf(task)).toBe("Review");
  await press("stop", qa);
  expect(columnOf(task)).toBe("QA");
  expect(tasks.get(task.id).status).toBe("draft");

  await expect(press("none", ids.done)).rejects.toThrow("can't move the task to Done");
  await expect(press("finish", ids.review)).rejects.toThrow("can't move the task to Review");
  await press("finish", ids.done);
  expect(tasks.get(task.id).status).toBe("done");
});

test("saving checks the layout, and moves only the cards of removed columns", async () => {
  const { id, layout } = withQa();
  const { board, create, columnOf, tasks, kinds } = setup(layout);
  const [draft, parked] = [create(), create()];
  await board.move({ id: parked.id, columnId: id });
  const before = tasks.get(parked.id);

  expect(() => board.save({ layout: standardLayout, moves: [] })).toThrow("Choose where");
  expect(() =>
    board.save({ layout: { ...layout, columns: layout.columns.slice(0, 1) }, moves: [] }),
  ).toThrow("No column finishes tasks");
  expect(board.get().layout).toEqual(layout);

  // Working starts agents, but saving a layout never does.
  board.save({ layout: standardLayout, moves: [{ from: id, to: ids.working }] });
  expect(columnOf(parked)).toBe("Working");
  expect(tasks.get(parked.id)).toMatchObject({
    status: "draft",
    updatedAt: before.updatedAt + 1,
  });
  expect(kinds(draft)).toEqual(["task.created"]);
  expect(board.get().previous).toEqual(layout);

  const landing = { ...layout.landing, draft: id };
  board.save({ layout: { ...layout, landing }, moves: [] });
  expect(columnOf(draft)).toBe("Drafts");
  expect(columnOf(create())).toBe("QA");
});

test("shows the standard board when the saved one can't be read, without replacing it", () => {
  const { board, settings } = setup();
  const identity = { scope: "app", projectId: null, key: boardLayoutKey } as const;
  settings.update({ ...identity, value: { columns: [] } });
  expect(board.get()).toMatchObject({ layout: standardLayout, problem: expect.any(String) });
  expect(settings.get(identity)?.value).toEqual({ columns: [] });
});

/** A Work workflow with an agent review, used by a group with one project. */
function setupWork() {
  const f = setup();
  const layout = presetLayout("agentReview", uuidv7);
  const work = { id: uuidv7(), name: "Work" };
  f.board.save({ layout, moves: [], workflow: work });
  const workProject = f.addProject("Job");
  const groupId = f.group(workProject);
  f.board.assign({ target: { kind: "group", id: groupId }, workflowId: work.id });
  const review = layout.columns.find(({ name }) => name === "Agent review")!.id;
  return { ...f, layout, work, workProject, groupId, review };
}

test("each project's cards follow its own workflow", async () => {
  const f = setupWork();
  const [personal, job] = [f.create(), f.create(f.workProject)];
  for (const task of [personal, job]) f.tasks.update({ id: task.id, status: "queued" });
  // The job's agent checks its work first. The other one waits for the user right away.
  expect(f.runAgent(job).status).toBe("queued");
  expect(f.columnOf(job)).toBe("Agent review");
  expect(f.runAgent(personal).status).toBe("pending_approval");
  expect(f.columnOf(personal)).toBe("Review");
  await expect(f.board.move({ id: personal.id, columnId: f.review })).rejects.toThrow(
    "“Agent review” isn't in the workflow this task's project uses.",
  );
  expect(f.kinds(personal)).not.toContain("task.moved");
});

test("a project's own workflow comes before its group's", () => {
  const f = setupWork();
  const target = { kind: "project", id: f.workProject } as const;
  const used = () => f.board.get().projectWorkflows;
  expect(used()).toEqual({ [f.workProject]: f.work.id });
  f.board.assign({ target, workflowId: DEFAULT_WORKFLOW_ID });
  expect(used()).toEqual({});
  const task = f.create(f.workProject);
  f.tasks.update({ id: task.id, status: "queued" });
  expect(f.runAgent(task).status).toBe("pending_approval");
  expect(f.board.assign({ target, workflowId: null }).projectWorkflows).toEqual({
    [f.workProject]: f.work.id,
  });
  // Leaving the group leaves its workflow.
  f.group();
  expect(used()).toEqual({});
  expect(() => f.board.assign({ target, workflowId: uuidv7() })).toThrow("Workflow not found");
  expect(() =>
    f.board.assign({ target: { kind: "group", id: uuidv7() }, workflowId: null }),
  ).toThrow("Project group not found");
});

test("changing workflow starts no agent, and moves a card only if its column is gone", async () => {
  const f = setupWork();
  const target = { kind: "project", id: f.workProject } as const;
  const [parked, drafted] = [f.create(f.workProject), f.create(f.workProject)];
  await f.board.move({ id: parked.id, columnId: f.review, action: "none" });
  const before = f.tasks.list();
  f.board.assign({ target, workflowId: DEFAULT_WORKFLOW_ID });
  expect(f.columnOf(parked)).toBe("Drafts");
  expect(f.columnOf(drafted)).toBe("Drafts");
  expect(f.tasks.list()).toEqual(before);
  f.board.assign({ target, workflowId: null });
  expect(f.columnOf(parked)).toBe("Agent review");
});

test("editing a workflow leaves the others alone, except for how shared columns look", async () => {
  const f = setupWork();
  const own = f.create();
  const parked = f.create(f.workProject);
  await f.board.move({ id: parked.id, columnId: f.review, action: "none" });
  const { id, layout: withVerify } = withQa({ name: "Verify" });
  f.board.save({ layout: withVerify, moves: [] });
  const names = (layout: BoardLayout) => layout.columns.map(({ name }) => name);
  expect(names(f.board.get().workflows[0]!.layout)).toEqual(names(f.layout));

  // Only Work's cards count when it loses a column.
  await f.board.move({ id: own.id, columnId: id });
  expect(() => f.board.save({ layout: standardLayout, moves: [], workflow: f.work })).toThrow(
    "Choose where the cards in “Agent review” go.",
  );
  const columns = standardLayout.columns.map((item) =>
    item.id === ids.review
      ? { ...item, name: "Check", tone: "queued" as const, buttons: item.buttons.slice(1) }
      : item,
  );
  const saved = f.board.save({
    layout: { ...standardLayout, columns },
    moves: [{ from: f.review, to: ids.review }],
    workflow: { ...f.work, name: "Job" },
  });
  expect(f.columnOf(parked)).toBe("Check");
  expect(f.columnOf(own)).toBe("Verify");
  expect(saved.workflows).toMatchObject([{ id: f.work.id, name: "Job", previous: f.layout }]);
  const shared = saved.layout.columns.find((item) => item.id === ids.review)!;
  expect(shared).toMatchObject({ name: "Check", tone: "queued" });
  expect(shared.buttons).toHaveLength(2);
});

test("workflows need their own name, and one column for each column name", () => {
  const f = setupWork();
  const add = (name: string, layout = standardLayout) =>
    f.board.save({ layout, moves: [], workflow: { id: uuidv7(), name } });
  expect(() => add("work")).toThrow("Another workflow is named “work”");
  expect(() => add("Default")).toThrow("Another workflow is named “Default”");
  expect(() => add("Other", presetLayout("agentReview", uuidv7))).toThrow(
    "The Work workflow already has a “Agent review” column",
  );
  expect(f.board.get().workflows).toHaveLength(1);
  expect(add("Other").workflows.map(({ name }) => name)).toEqual(["Work", "Other"]);
});

test("deleting a workflow returns its projects to the next choice", async () => {
  const f = setupWork();
  const task = f.create(f.workProject);
  await f.board.move({ id: task.id, columnId: f.review, action: "none" });
  expect(f.board.deleteWorkflow(f.work.id)).toMatchObject({
    workflows: [],
    assignments: { groups: {}, projects: {} },
    projectWorkflows: {},
  });
  expect(f.columnOf(task)).toBe("Drafts");
  expect(() => f.board.deleteWorkflow(f.work.id)).toThrow("Workflow not found");
  expect(() => f.board.deleteWorkflow(DEFAULT_WORKFLOW_ID)).toThrow("can't be deleted");
});

test("a finished task goes to Done only when nothing is left to merge", () => {
  const columns = standardLayout.columns.map((item) =>
    item.id === ids.working ? { ...item, whenFinished: ids.done } : item,
  );
  const f = setup({ ...standardLayout, columns });
  const run = (ok: boolean, outcome?: TurnOutcome) => {
    const task = f.create();
    f.tasks.update({ id: task.id, status: "queued" });
    return [f.runAgent(task, ok, outcome).status, f.columnOf(task)];
  };
  expect(run(true, { unmerged: false, folderChanged: true })).toEqual(["done", "Done"]);
  expect(run(true, { unmerged: true, folderChanged: null })).toEqual([
    "pending_approval",
    "Review",
  ]);
  expect(run(true)).toEqual(["pending_approval", "Review"]);
  expect(run(false)).toEqual(["needs_input", "Needs input"]);
});
