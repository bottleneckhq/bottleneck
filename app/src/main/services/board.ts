import type { Operations, WorkspaceState } from "#api";
import {
  DEFAULT_WORKFLOW_ID,
  DEFAULT_WORKFLOW_NAME,
  uuidv7,
  type BoardLayout,
  type Task,
} from "#schema";
import type { z } from "zod";

import {
  boardLayoutKey,
  canSend,
  checkLayout,
  findColumn,
  keepsRunningCards,
  needsInputColumnIds,
  previousBoardLayoutKey,
  relocateCards,
  resolveColumn,
} from "../../shared/board-layout.js";
import {
  checkSharedNames,
  withSharedLooks,
  workflowAssignmentsKey,
  workflowKey,
} from "../../shared/workflows.js";
import { discardsWork, isMergeable, unmergedWorkError } from "../../shared/worktrees.js";
import { transaction, type Database } from "../db/connection.js";
import { ApiError } from "../ipc/router.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createRunsRepository } from "../repositories/runs.js";
import { createWorkflowsRepository } from "../repositories/workflows.js";
import type { SettingsService } from "./settings.js";
import type { TaskRepliesService } from "./task-replies.js";
import type { TasksService } from "./tasks.js";

type Input<Name extends keyof Operations> = z.output<Operations[Name]["input"]>;

/** What moving a card can need from the rest of the app. */
interface MoveContext {
  permissions?: { get(id: string): { requests: readonly unknown[] } } | undefined;
  workspaces?:
    | {
        state(id: string): WorkspaceState;
        /** Asks the user to approve the merge, then starts it. `onLanded` settles the task. */
        merge(id: string, onLanded: () => void): Promise<WorkspaceState>;
        /** Settles a task with nothing to merge. Returns false when it has unmerged work. */
        finishEmpty(id: string, onLanded: () => void): Promise<boolean>;
        discard(id: string): void;
      }
    | undefined;
}

const setting = (key: string) => ({ scope: "app", projectId: null, key }) as const;

/** Owns the workflows, and what happens when a card arrives in a column. */
export function createBoardService(
  db: Database,
  deviceId: string,
  settings: SettingsService,
  tasks: TasksService,
  replies: TaskRepliesService,
  now = Date.now,
) {
  const runs = createRunsRepository(db);
  const events = createEventsRepository(db);
  const projects = createProjectsRepository(db);
  const workflows = createWorkflowsRepository(db);
  const layoutOf = (task: Task) => workflows.layoutFor(task.projectId);

  const hasStarted = (id: string) =>
    runs.list({ taskId: id }).some((run) => run.timing.startedAt !== null);
  const hasLiveRun = (id: string) => runs.list({ taskId: id, activeOnly: true }).length > 0;

  /** Adds a line to the task's activity. */
  function note(taskId: string, message: string) {
    const timestamp = now();
    const event = events.insert({
      id: uuidv7(),
      taskId,
      runId: null,
      kind: "board.notice",
      message,
      data: {},
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
      deviceId,
    });
    db.prepare("INSERT INTO change_log (entity, entity_id, changed_at) VALUES ('event', ?, ?)").run(
      event.id,
      timestamp,
    );
  }

  /** Whether a column has run an agent on this card since the user last replied to or moved it. */
  function alreadyRan(taskId: string, columnId: string): boolean {
    return Boolean(
      db
        .prepare(
          `SELECT 1 FROM events WHERE task_id = ? AND deleted_at IS NULL AND kind = 'task.moved'
             AND json_extract(data, '$.ran') = 1 AND json_extract(data, '$.to') = ?
             AND id >= COALESCE((SELECT MAX(id) FROM events
               WHERE task_id = ? AND deleted_at IS NULL AND (
                 (kind = 'user.message' AND json_extract(data, '$.boardColumnId') IS NULL)
                 OR (kind = 'task.moved' AND json_extract(data, '$.by') = 'user'))), '')
           LIMIT 1`,
        )
        .get(taskId, columnId, taskId),
    );
  }

  function state(): z.output<Operations["board.get"]["output"]> {
    const resolve = workflows.resolver();
    return {
      ...workflows.main(),
      workflows: workflows.list(),
      assignments: workflows.assignments(),
      projectWorkflows: Object.fromEntries(
        projects
          .list()
          .map(({ id }) => [id, resolve(id)] as const)
          .filter(([, workflow]) => workflow !== DEFAULT_WORKFLOW_ID),
      ),
    };
  }

  /** Writes one workflow. `previous` is the layout to offer for undoing it. */
  function write(id: string, name: string, layout: BoardLayout, previous: BoardLayout | null) {
    if (id !== DEFAULT_WORKFLOW_ID) {
      settings.update({
        ...setting(workflowKey(id)),
        value: { name, layout: toJson(layout), previous: previous && toJson(previous) },
      });
      return;
    }
    if (previous) settings.update({ ...setting(previousBoardLayoutKey), value: toJson(previous) });
    settings.update({ ...setting(boardLayoutKey), value: toJson(layout) });
  }

  function save({ layout, moves, workflow }: Input<"board.save">) {
    transaction(db, () => {
      const id = workflow?.id ?? DEFAULT_WORKFLOW_ID;
      const isDefault = id === DEFAULT_WORKFLOW_ID;
      const name = isDefault ? DEFAULT_WORKFLOW_NAME : workflow!.name;
      const main = { id: DEFAULT_WORKFLOW_ID, name: DEFAULT_WORKFLOW_NAME, ...workflows.main() };
      const saved = [main, ...workflows.list()];
      const current = saved.find((item) => item.id === id);
      const others = saved.filter((item) => item !== current);
      const resolve = workflows.resolver();
      const cards = relocateCards(
        current?.layout ?? layout,
        layout,
        new Map(moves.map(({ from, to }) => [from, to])),
        current
          ? tasks.list().filter((task) => !task.conversation && resolve(task.projectId) === id)
          : [],
      );
      const errors = [
        ...checkLayout(layout).errors,
        // One that can't be read shows the standard board, whose names it isn't using.
        ...checkSharedNames(
          layout,
          others.filter(({ problem }) => !problem),
        ),
        ...cards.errors,
      ].map(({ message }) => message);
      if (others.some((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase()))
        errors.unshift(`Another workflow is named “${name}”. Choose a different name.`);
      if (errors.length > 0) throw new ApiError("invalid_input", errors.join("\n"));
      const changed = current && JSON.stringify(current.layout) !== JSON.stringify(layout);
      write(id, name, layout, changed ? current.layout : (current?.previous ?? null));
      for (const { task, to } of cards.cards) tasks.relocate(task, layout, to.id);
      // A column looks the same in every workflow, because the board shows it once.
      for (const other of others) {
        const next = withSharedLooks(other.layout, layout);
        if (!other.problem && JSON.stringify(next) !== JSON.stringify(other.layout))
          write(other.id, other.name, next, other.previous);
      }
    });
    return state();
  }

  function assign({ target, workflowId }: Input<"board.assign">) {
    transaction(db, () => {
      const { kind, id } = target;
      const project = kind === "project" ? projects.get(id) : null;
      if (kind === "project" && (!project || project.deletedAt !== null))
        throw new ApiError("not_found", "Project not found");
      if (kind === "group" && !workflows.groups().some((group) => group.id === id))
        throw new ApiError("not_found", "Project group not found");
      if (
        workflowId !== null &&
        workflowId !== DEFAULT_WORKFLOW_ID &&
        !workflows.list().some((item) => item.id === workflowId)
      )
        throw new ApiError("not_found", "Workflow not found");
      const { groups, projects: chosen } = workflows.assignments();
      const value = { groups: { ...groups }, projects: { ...chosen } };
      const list = kind === "project" ? value.projects : value.groups;
      if (workflowId === null) delete list[id];
      else list[id] = workflowId;
      settings.update({ ...setting(workflowAssignmentsKey), value });
    });
    return state();
  }

  function deleteWorkflow(id: string) {
    transaction(db, () => {
      if (id === DEFAULT_WORKFLOW_ID)
        throw new ApiError("invalid_input", "The Default workflow can't be deleted.");
      if (!workflows.list().some((item) => item.id === id))
        throw new ApiError("not_found", "Workflow not found");
      const { groups, projects: chosen } = workflows.assignments();
      const without = (list: Record<string, string>) =>
        Object.fromEntries(Object.entries(list).filter(([, workflow]) => workflow !== id));
      settings.update({
        ...setting(workflowAssignmentsKey),
        value: { groups: without(groups), projects: without(chosen) },
      });
      settings.remove(workflowKey(id));
    });
    return state();
  }

  /** Puts a card where its button sends it, once its merge ends. The board can have changed since. */
  function land(id: string, from: string, columnId: string) {
    const layout = layoutOf(tasks.get(id));
    const to = findColumn(layout, columnId);
    const status = to?.arrival.action === "finish" ? "done" : "pending_approval";
    if (tasks.get(id).status !== status) tasks.update({ id, status });
    if (to && resolveColumn(layout, tasks.get(id)).id !== to.id)
      tasks.move(id, to.id, { from, by: "user", ran: false });
  }

  /**
   * Does what a button or the card's new column asks for. Returns the merge it started, or null
   * when the card has already moved.
   */
  async function move(
    { id, columnId, action: chosen, discardUnmerged = false }: Input<"tasks.move">,
    { permissions, workspaces }: MoveContext = {},
  ): Promise<WorkspaceState | null> {
    const task = tasks.get(id);
    if (task.conversation) throw new ApiError("invalid_input", "This task isn't on the board.");
    const layout = layoutOf(task);
    const to = findColumn(layout, columnId);
    if (!to) {
      const elsewhere = [workflows.main(), ...workflows.list()]
        .map((item) => findColumn(item.layout, columnId))
        .find(Boolean);
      throw new ApiError(
        "not_found",
        elsewhere
          ? `“${elsewhere.name}” isn't in the workflow this task's project uses.`
          : "That column is no longer on the board.",
      );
    }
    const from = resolveColumn(layout, task);
    const action = chosen ?? to.arrival.action;
    if (from.id === to.id && action !== "merge") return null;
    if (!canSend(from, action, to))
      throw new ApiError("invalid_input", `This button can't move the task to ${to.name}.`);
    const place = (ran = false) => tasks.move(id, to.id, { from: from.id, by: "user", ran });

    switch (action) {
      case "merge":
        if (!workspaces) throw new ApiError("invalid_input", "This task has no worktree to merge.");
        return workspaces.merge(id, () => land(id, from.id, to.id));
      case "finish": {
        if (task.status === "done") {
          place();
          return null;
        }
        const workspace = workspaces?.state(id) ?? null;
        if (!discardUnmerged) {
          if (workspaces && isMergeable(task, workspace)) {
            // Looks in the worktree too, since edits there since the last turn aren't saved.
            if (await workspaces.finishEmpty(id, () => land(id, from.id, to.id))) return null;
            throw new ApiError("invalid_input", unmergedWorkError);
          }
          if (discardsWork(task, workspace)) throw new ApiError("invalid_input", unmergedWorkError);
        }
        transaction(db, () => {
          tasks.update({ id, status: "done" });
          place();
        });
        workspaces?.discard(id);
        return null;
      }
      case "run": {
        if (permissions?.get(id).requests.length)
          throw new ApiError(
            "invalid_input",
            "Resolve the pending permission request or stop the task first.",
          );
        const busy = task.status === "working" || task.status === "queued";
        if (busy && !keepsRunningCards(layout, to)) {
          // It is already running or about to, so there is nothing to start.
          if (to.id === layout.landing[task.status]) place();
          return null;
        }
        if (to.arrival.action !== "run") {
          // It waits here until its agent starts, then follows the board.
          transaction(db, () => {
            tasks.update({ id, status: "queued" });
            place();
          });
          return null;
        }
        const instructions = to.arrival.instructions.trim();
        transaction(db, () => {
          // First, so the queued card follows the rules of its new column.
          place(!busy || instructions !== "");
          // A task's first run is always its own prompt.
          if (instructions && hasStarted(id)) sendInstructions(id, to, instructions);
          else if (!busy) tasks.update({ id, status: "queued" });
        });
        return null;
      }
      case "stop":
        transaction(db, () => {
          tasks.update({ id, status: "draft" });
          place();
        });
        return null;
      case "none": {
        // Leaving a finishing column reopens the task. Moving on from a stopped agent's problem
        // settles it.
        const settles =
          (task.status === "done" && to.arrival.action !== "finish") ||
          (task.status === "needs_input" &&
            !needsInputColumnIds(layout).includes(to.id) &&
            !hasLiveRun(id));
        transaction(db, () => {
          if (settles) tasks.update({ id, status: hasStarted(id) ? "pending_approval" : "draft" });
          place();
        });
        return null;
      }
    }
  }

  function sendInstructions(id: string, to: { id: string; name: string }, message: string) {
    replies.submit({ id, message }, { boardColumnId: to.id, boardColumn: to.name });
  }

  /**
   * Runs the agent again when its finished card arrives in a column that asks for it. Never
   * throws, because the run it follows has already ended.
   */
  function agentFinished(before: Task, after: Task): void {
    if (after.conversation) return;
    const layout = layoutOf(after);
    const from = resolveColumn(layout, before);
    const to = resolveColumn(layout, after);
    if (from.id === to.id || to.arrival.action !== "run") return;
    const instructions = to.arrival.instructions.trim();
    if (!instructions) return;
    try {
      if (alreadyRan(after.id, to.id)) {
        note(
          after.id,
          `${to.name} already ran an agent on this card, so it is waiting for you. Reply or move the card to continue.`,
        );
        return;
      }
      transaction(db, () => {
        tasks.move(after.id, to.id, { from: from.id, by: "agent", ran: true });
        sendInstructions(after.id, to, instructions);
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      note(after.id, `${to.name} could not start its agent: ${reason}`);
    }
  }

  return { get: state, save, assign, deleteWorkflow, move, agentFinished };
}

/** Settings hold plain JSON. */
const toJson = (layout: BoardLayout) => JSON.parse(JSON.stringify(layout)) as z.core.util.JSONType;

export type BoardService = ReturnType<typeof createBoardService>;
