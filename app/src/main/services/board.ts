import type { Operations, WorkspaceState } from "#api";
import { boardLayoutSchema, uuidv7, type BoardLayout, type Task } from "#schema";
import type { z } from "zod";

import {
  boardLayoutKey,
  checkLayout,
  findColumn,
  keepsRunningCards,
  previousBoardLayoutKey,
  readLayout,
  relocateCards,
  resolveColumn,
} from "../../shared/board-layout.js";
import { discardsWork, mergesWhenDone } from "../../shared/worktrees.js";
import { transaction, type Database } from "../db/connection.js";
import { ApiError } from "../ipc/router.js";
import { createEventsRepository } from "../repositories/events.js";
import { createRunsRepository } from "../repositories/runs.js";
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
        /** Asks the user to approve the merge, then starts it. */
        merge(id: string): Promise<WorkspaceState>;
        discard(id: string): void;
      }
    | undefined;
}

const setting = (key: string) => ({ scope: "app", projectId: null, key }) as const;

/** Owns the board's columns, and what happens when a card arrives in one. */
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
  const read = () => readLayout(settings.get(setting(boardLayoutKey))?.value);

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

  const state = () => {
    const { layout, problem } = read();
    const previous = boardLayoutSchema.safeParse(
      settings.get(setting(previousBoardLayoutKey))?.value,
    );
    return { layout, previous: previous.success ? previous.data : null, problem };
  };

  function save({ layout, moves }: Input<"board.save">) {
    transaction(db, () => {
      const current = read().layout;
      const cards = relocateCards(
        current,
        layout,
        new Map(moves.map(({ from, to }) => [from, to])),
        tasks.list().filter((task) => !task.conversation),
      );
      const errors = [...checkLayout(layout).errors, ...cards.errors];
      if (errors.length > 0)
        throw new ApiError("invalid_input", errors.map(({ message }) => message).join("\n"));
      if (JSON.stringify(current) !== JSON.stringify(layout))
        settings.update({ ...setting(previousBoardLayoutKey), value: toJson(current) });
      settings.update({ ...setting(boardLayoutKey), value: toJson(layout) });
      for (const { task, to } of cards.cards) tasks.relocate(task, layout, to.id);
    });
    return state();
  }

  /** Returns the merge it started, or null when the card has already moved. */
  async function move(
    { id, columnId, discardUnmerged = false }: Input<"tasks.move">,
    { permissions, workspaces }: MoveContext = {},
  ): Promise<WorkspaceState | null> {
    const task = tasks.get(id);
    if (task.conversation) throw new ApiError("invalid_input", "This task isn't on the board.");
    const { layout } = read();
    const to = findColumn(layout, columnId);
    if (!to) throw new ApiError("not_found", "That column is no longer on the board.");
    const from = resolveColumn(layout, task);
    if (from.id === to.id) return null;
    const place = (ran = false) => tasks.move(id, to.id, { from: from.id, by: "user", ran });

    switch (to.arrival.action) {
      case "finish": {
        if (task.status === "done") {
          place();
          return null;
        }
        const workspace = workspaces?.state(id) ?? null;
        if (workspaces && mergesWhenDone(task, workspace)) {
          // Merged work waits where it is to be verified. Moving the card again finishes it.
          const merge = await workspaces.merge(id);
          // With nothing to merge the task is already done, in the board's own done column.
          const finished = tasks.get(id);
          if (finished.status === "done" && resolveColumn(read().layout, finished).id !== to.id)
            place();
          return merge;
        }
        if (discardsWork(task, workspace) && !discardUnmerged)
          throw new ApiError(
            "invalid_input",
            "This task has unmerged changes, which finishing it would delete.",
          );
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
          task.status === "done" ||
          (task.status === "needs_input" &&
            to.id !== layout.landing.needs_input &&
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
   * Runs the agent again when its finished card arrives in a column that asks for it. Returns
   * whether it did. Never throws, because the run it follows has already ended.
   */
  function agentFinished(before: Task, after: Task): boolean {
    if (after.conversation) return false;
    const { layout } = read();
    const from = resolveColumn(layout, before);
    const to = resolveColumn(layout, after);
    if (from.id === to.id || to.arrival.action !== "run") return false;
    const instructions = to.arrival.instructions.trim();
    if (!instructions) return false;
    try {
      if (alreadyRan(after.id, to.id)) {
        note(
          after.id,
          `${to.name} already ran an agent on this card, so it is waiting for you. Reply or move the card to continue.`,
        );
        return false;
      }
      transaction(db, () => {
        tasks.move(after.id, to.id, { from: from.id, by: "agent", ran: true });
        sendInstructions(after.id, to, instructions);
      });
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      note(after.id, `${to.name} could not start its agent: ${reason}`);
      return false;
    }
  }

  return { get: state, save, move, agentFinished };
}

/** Settings hold plain JSON. */
const toJson = (layout: BoardLayout) => JSON.parse(JSON.stringify(layout)) as z.core.util.JSONType;

export type BoardService = ReturnType<typeof createBoardService>;
