import { MAX_ATTACHMENTS, type Operations } from "#api";
import { taskSchema, uuidv7, type BoardLayout, type Task } from "#schema";
import type { z } from "zod";

import {
  findColumn,
  finishes,
  landingColumnId,
  placeTask,
  resolveColumn,
  type TurnOutcome,
} from "../../shared/board-layout.js";
import { sameModel, switchTargets } from "../../shared/agent-switch.js";
import { executionKey, permissionModeKey } from "../../shared/execution.js";
import { reaches } from "../../shared/task-dependencies.js";
import { cleanTags } from "../../shared/task-tags.js";
import { taskWorktreeKey } from "../../shared/worktrees.js";
import { transaction, type Database } from "../db/connection.js";
import { lastOwnStart } from "../execution/turn-events.js";
import { ApiError } from "../ipc/router.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createTasksRepository } from "../repositories/tasks.js";
import { createRunsRepository } from "../repositories/runs.js";
import { createSettingsRepository } from "../repositories/settings.js";
import { createWorkflowsRepository } from "../repositories/workflows.js";
import { assignTaskAgent } from "./agent-assignment.js";
import type { AttachmentsService } from "./attachments.js";
import { isExternal } from "./external-runs.js";
import { createSettingsService } from "./settings.js";

type Input<Name extends keyof Operations> = z.output<Operations[Name]["input"]>;
const mutableFields = [
  "projectId",
  "title",
  "body",
  "status",
  "needsInputReason",
  "provider",
  "model",
  "effortLevel",
  "tags",
  "dependsOn",
] as const;

/** What a draft will send: its title stands in for an empty prompt. */
const promptOf = (task: Task) => (task.body.trim() ? task.body : task.title);

/**
 * Whether a change is part of the task's conversation: an edited draft prompt, a run that was
 * requested, started, or ended, or an agent asking for something. The CLI's `converses` must match.
 */
function continuesConversation(previous: Task, next: Task): boolean {
  if (previous.status === "draft" && promptOf(previous) !== promptOf(next)) return true;
  if (next.status === previous.status && next.needsInputReason === previous.needsInputReason)
    return false;
  return (
    next.status === "queued" ||
    next.status === "working" ||
    previous.status === "working" ||
    // Without a reason, a person moved the task there.
    next.needsInputReason !== null
  );
}

/** Owns each task mutation and the timeline/outbox writes that accompany it. */
export function createTasksService(
  db: Database,
  deviceId: string,
  now = Date.now,
  attachments?: AttachmentsService,
) {
  const tasks = createTasksRepository(db);
  const projects = createProjectsRepository(db);
  const events = createEventsRepository(db);
  const runs = createRunsRepository(db);
  const savedSettings = createSettingsRepository(db);
  const workflows = createWorkflowsRepository(db);
  const settings = createSettingsService(db, deviceId, now);

  function hasAssignment(id: string): boolean {
    return Boolean(
      db
        .prepare(
          "SELECT 1 FROM events WHERE task_id = ? AND deleted_at IS NULL AND json_extract(data, '$.agentAssigned') = 1 LIMIT 1",
        )
        .get(id),
    );
  }

  const startedRuns = (id: string) =>
    runs.list({ taskId: id }).filter((run) => run.timing.startedAt !== null);

  function requireTask(id: string): Task {
    const task = tasks.get(id);
    if (!task) throw new ApiError("not_found", "Task not found");
    return task;
  }

  function validate(value: unknown): Task {
    const parsed = taskSchema.safeParse(value);
    if (!parsed.success) throw new ApiError("invalid_input", parsed.error.message);
    return parsed.data;
  }

  /**
   * `updatedAt` orders and ages cards by their conversation, so only the user's or the agent's side
   * of it brings it to the current time. Other changes, such as moving a card, add 1 ms, which
   * keeps the card's place but still shows that it changed.
   */
  function touch(previous: Task, next: Task, spoke = continuesConversation(previous, next)): Task {
    const updatedAt = previous.updatedAt + 1;
    return validate({ ...next, updatedAt: spoke ? Math.max(now(), updatedAt) : updatedAt });
  }

  function commit(
    task: Task,
    kind: string,
    message: string,
    data: Record<string, string | string[] | boolean | null>,
  ) {
    return transaction(db, () => {
      tasks.save(task);
      // An edit can leave `updatedAt` in the past, so record when it really happened.
      const timestamp = Math.max(now(), task.updatedAt);
      const event = events.insert({
        id: uuidv7(),
        taskId: task.id,
        runId: null,
        kind,
        message,
        data,
        createdAt: timestamp,
        updatedAt: timestamp,
        deletedAt: null,
        deviceId,
      });
      const log = db.prepare(
        "INSERT INTO change_log (entity, entity_id, changed_at) VALUES (?, ?, ?)",
      );
      log.run("task", task.id, timestamp);
      log.run("event", event.id, timestamp);
      return task;
    });
  }

  /**
   * Moves the card along with a status change, following its workflow's rules. A finished card sent
   * to a column for done tasks is marked done, unless it has unmerged changes or they couldn't be
   * checked. Marking it done would delete those, so it waits for the user.
   */
  function withColumn(previous: Task, next: Task, outcome?: TurnOutcome): Task {
    if (previous.status === next.status || next.conversation) return next;
    const layout = workflows.layoutFor(next.projectId);
    const from = resolveColumn(layout, previous);
    const to = landingColumnId(layout, from, next.status, {
      reason: next.needsInputReason,
      outcome,
    });
    if (next.status !== "pending_approval" || !finishes(findColumn(layout, to)))
      return placeTask(layout, next, to);
    if (outcome?.unmerged === false) return placeTask(layout, { ...next, status: "done" }, to);
    return placeTask(layout, next, layout.landing.pending_approval);
  }

  /** A task's own settings are saved under its project, so they move with the task. */
  function moveSettings(id: string, from: string, to: string) {
    for (const key of [permissionModeKey(id), executionKey(id), taskWorktreeKey(id)]) {
      // Read the record directly: the previous project may have been deleted.
      const saved = savedSettings.find({ scope: "project", projectId: from, key });
      if (saved?.deletedAt === null)
        settings.update({ scope: "project", projectId: to, key, value: saved.value });
    }
  }

  /** Older CLI hooks recorded Codex's model on the run but left the task unset. */
  function restoreTerminalModel(task: Task) {
    if (task.provider !== "codex" || task.model !== null) return;
    const start = lastOwnStart(db, task.id);
    if (!start) return;
    const run = runs.get(String(start["run_id"]));
    if (!run || !isExternal(run) || run.provider !== task.provider || sameModel(run.model, null))
      return;
    const edited = db
      .prepare(
        `SELECT 1 FROM events
         WHERE task_id = ? AND id > ? AND deleted_at IS NULL
           AND kind IN ('task.updated', 'task.status_changed')
           AND (json_type(data, '$.switchContext') IS NOT NULL
                OR EXISTS (SELECT 1 FROM json_each(data, '$.fields') WHERE value = 'model'))
         LIMIT 1`,
      )
      .get(task.id, String(start["id"]));
    if (!edited)
      commit(touch(task, { ...task, model: run.model }), "task.updated", "Task model recorded", {
        fields: ["model"],
      });
  }

  // Older cards inherited live defaults. Preserve their recorded run, or capture
  // the queued choice before settings can change. The event also distinguishes
  // an assigned CLI default (null) from an unresolved draft preference.
  transaction(db, () => {
    for (const previous of tasks.list()) {
      if (hasAssignment(previous.id)) {
        restoreTerminalModel(previous);
        continue;
      }
      const run = startedRuns(previous.id)[0];
      if (!run && previous.status !== "queued") continue;
      const assigned = run
        ? {
            ...previous,
            provider: run.provider,
            model: run.model === "cli-default" ? null : run.model,
            effortLevel: previous.effortLevel ?? run.effort.level,
          }
        : assignTaskAgent(db, previous);
      commit(touch(previous, assigned), "task.updated", "Task agent assigned", {
        agentAssigned: true,
        fields: ["provider", "model", "effortLevel"],
      });
    }
  });

  function assertForkable({ taskId, eventId }: NonNullable<Task["forkedFrom"]>) {
    requireTask(taskId);
    const response = events.get(eventId);
    const run = response?.runId ? runs.get(response.runId) : null;
    if (
      response?.taskId !== taskId ||
      response.kind !== "run.exited" ||
      run?.exitReason !== "completed"
    )
      throw new ApiError("invalid_input", "Only a completed response can be forked.");
    if (run.provider === "antigravity")
      throw new ApiError(
        "invalid_input",
        "Antigravity's responses can't be forked, since they can't be sent to another session.",
      );
  }

  function assertPrerequisites(task: Task, previous: readonly string[]) {
    for (const id of task.dependsOn ?? []) {
      // One that was there before may have been archived or moved since.
      if (previous.includes(id)) continue;
      const other = tasks.get(id);
      if (!other || other.conversation || other.projectId !== task.projectId)
        throw new ApiError("invalid_input", "A task can only depend on tasks in its project.");
      if (reaches(id, task.id, (next) => tasks.get(next)?.dependsOn ?? []))
        throw new ApiError(
          "invalid_input",
          id === task.id
            ? "A task can't depend on itself."
            : `“${other.title}” already depends on this task.`,
        );
    }
  }

  /** `marks` holds fields the API doesn't accept. Its times order tasks that are created together. */
  function create(
    input: Input<"tasks.create">,
    marks: Partial<
      Pick<Task, "epicId" | "conversation" | "dependsOn" | "createdAt" | "updatedAt">
    > = {},
  ): Task {
    const project = projects.get(input.projectId);
    if (!project || project.deletedAt !== null)
      throw new ApiError("not_found", "Project not found");
    if (input.forkedFrom) assertForkable(input.forkedFrom);
    const timestamp = now();
    const task = validate({
      ...marks,
      ...(input.forkedFrom && { forkedFrom: input.forkedFrom }),
      id: uuidv7(),
      projectId: input.projectId,
      title: input.title.trim(),
      body: input.body,
      status: "draft",
      needsInputReason: null,
      provider: input.provider ?? null,
      model: input.model ?? null,
      effortLevel: input.effortLevel ?? null,
      tags: cleanTags(input.tags ?? []),
      createdAt: marks.createdAt ?? timestamp,
      updatedAt: marks.updatedAt ?? timestamp,
      deletedAt: null,
      deviceId,
    });
    const uploads = input.attachments ?? [];
    if (uploads.length > 0 && !attachments)
      throw new ApiError("not_implemented", "Image attachments are not available.");
    return transaction(db, () => {
      commit(task, "task.created", "Task created", {});
      attachments?.send(task.id, null, uploads, timestamp);
      return task;
    });
  }

  return {
    list: tasks.list,
    get: requireTask,
    create,
    /** Writes fields that `tasks.update` does not accept, for the epics service. */
    save(task: Task, message: string): Task {
      const previous = requireTask(task.id);
      return commit(touch(previous, task), "task.updated", message, {});
    },
    /** `outcome` is what a finished agent left, which the board's rules can check. */
    update(input: Input<"tasks.update">, outcome?: TurnOutcome): Task {
      const previous = requireTask(input.id);
      if (
        previous.epicId &&
        input.projectId !== undefined &&
        input.projectId !== previous.projectId
      )
        throw new ApiError("invalid_input", "Remove this task from its epic before moving it.");
      const { attachments: uploads = [], context, interrupt, ...fields } = input;
      let next = { ...previous, ...fields };
      const active = runs.list({ taskId: previous.id, activeOnly: true });
      if (next.status === "queued" && previous.status !== "queued")
        // Replies wait for a terminal's turn to end, but there's nothing to send without one.
        if (active.some(isExternal))
          throw new ApiError(
            "invalid_input",
            "The agent is still on this task in your terminal. Send a reply to continue it here.",
          );
      const run = startedRuns(previous.id).at(-1);
      if (uploads.length > 0) {
        if (previous.status !== "draft" || run || !["draft", "queued"].includes(next.status))
          throw new ApiError(
            "invalid_input",
            "Only drafts that have never started can add prompt images.",
          );
        if (!attachments)
          throw new ApiError("not_implemented", "Image attachments are not available.");
        const originalCount = attachments
          .list(previous.id)
          .filter((image) => image.eventId === null).length;
        if (originalCount + uploads.length > MAX_ATTACHMENTS)
          throw new ApiError(
            "invalid_input",
            `Attach up to ${MAX_ATTACHMENTS} images to one prompt.`,
          );
      }
      if (input.projectId !== undefined && input.projectId !== previous.projectId) {
        if (run)
          throw new ApiError(
            "invalid_input",
            "The project cannot change after a task has started.",
          );
        const project = projects.get(input.projectId);
        if (!project || project.deletedAt !== null)
          throw new ApiError("not_found", "Project not found");
        // They stay behind in the other project.
        if (input.dependsOn === undefined) delete next.dependsOn;
      }
      if (run) {
        const provider =
          input.provider === undefined ? (previous.provider ?? run.provider) : input.provider;
        if (provider === null)
          throw new ApiError("invalid_input", "A started task needs an agent. Choose one.");
        // Going back to the agent of the last turn is always possible, since nothing has moved yet.
        if (provider !== previous.provider && provider !== run.provider) {
          if (previous.conversation)
            throw new ApiError("invalid_input", "This conversation's agent cannot change.");
          if (!switchTargets.includes(provider))
            throw new ApiError(
              "invalid_input",
              "A started task can only move to Claude, Codex, or Grok.",
            );
        }
        next.provider = provider;
        // The previous agent's model and effort mean nothing to another one.
        if (provider !== previous.provider) {
          next.model = input.model ?? null;
          next.effortLevel = input.effortLevel ?? null;
        }
      }
      const preferencesChanged = (["projectId", "provider", "model", "effortLevel"] as const).some(
        (field) => input[field] !== undefined && input[field] !== previous[field],
      );
      if (interrupt && preferencesChanged && active.length > 0) {
        if (active.some(isExternal))
          throw new ApiError(
            "invalid_input",
            "The agent is still on this task in your terminal. Stop it there first.",
          );
        // The dispatcher stops a run whose task is queued, then starts the next one.
        next.status = "queued";
      } else if (
        (active.length > 0 ||
          previous.status === "working" ||
          (previous.status === "queued" && run)) &&
        preferencesChanged
      )
        throw new ApiError(
          "invalid_input",
          "Wait for the current turn to finish before changing task settings.",
        );
      const assigning = next.status === "queued" && !hasAssignment(previous.id);
      if (assigning && !run) next = assignTaskAgent(db, next);
      if (input.title !== undefined) next.title = input.title.trim();
      if (input.tags !== undefined) next.tags = cleanTags(input.tags);
      if (input.dependsOn !== undefined) next.dependsOn = [...new Set(input.dependsOn)];
      if (next.status !== "needs_input") next.needsInputReason = null;
      const validated = validate(next);
      if (input.dependsOn !== undefined)
        assertPrerequisites(
          validated,
          validated.projectId === previous.projectId ? (previous.dependsOn ?? []) : [],
        );
      const changed = mutableFields.filter(
        (field) => JSON.stringify(previous[field]) !== JSON.stringify(validated[field]),
      );
      // Saved with the change, so it applies whenever the next turn starts, even after a restart.
      const switched =
        run &&
        !previous.conversation &&
        (changed.includes("provider") ||
          changed.includes("model") ||
          (context !== undefined &&
            (validated.provider !== run.provider || !sameModel(validated.model, run.model))))
          ? { switchContext: context ?? null }
          : null;
      if (changed.length === 0 && uploads.length === 0 && !switched) return previous;
      const task = touch(
        previous,
        withColumn(previous, validated, outcome),
        uploads.length > 0 || continuesConversation(previous, validated),
      );
      return transaction(db, () => {
        if (task.projectId !== previous.projectId)
          moveSettings(task.id, previous.projectId, task.projectId);
        if (previous.status === task.status) {
          commit(task, "task.updated", "Task updated", {
            fields: uploads.length > 0 ? [...changed, "attachments"] : changed,
            ...switched,
          });
        } else {
          commit(task, "task.status_changed", `Moved to ${task.status.replaceAll("_", " ")}`, {
            from: previous.status,
            to: task.status,
            needsInputReason: task.needsInputReason,
            ...(assigning ? { agentAssigned: true } : {}),
            ...switched,
          });
        }
        if (uploads.length > 0) attachments?.send(task.id, null, uploads, now());
        return task;
      });
    },
    /**
     * Brings `updatedAt` to the current time for a message or run that leaves the status alone,
     * such as a reply to a working agent. Its own event is already in the timeline.
     */
    recordActivity(id: string) {
      const previous = tasks.get(id);
      if (!previous || previous.deletedAt !== null) return;
      transaction(db, () => {
        const task = tasks.save(touch(previous, previous, true));
        db.prepare("INSERT INTO change_log (entity, entity_id, changed_at) VALUES (?, ?, ?)").run(
          "task",
          id,
          task.updatedAt,
        );
      });
    },
    /** Records that a card moved to a column. The caller does what the column asks for. */
    move(
      id: string,
      columnId: string,
      data: { from: string; by: "user" | "agent"; ran: boolean },
    ): Task {
      const previous = requireTask(id);
      const next = touch(
        previous,
        placeTask(workflows.layoutFor(previous.projectId), previous, columnId),
      );
      return commit(next, "task.moved", "Card moved", { ...data, to: columnId });
    },
    /**
     * Keeps a card's column correct under a new layout. The user didn't edit the task, so it
     * keeps its place and age on the board.
     */
    relocate(previous: Task, layout: BoardLayout, columnId: string) {
      const next = placeTask(layout, previous, columnId);
      if (JSON.stringify(next.placement) === JSON.stringify(previous.placement)) return;
      commit({ ...next, updatedAt: previous.updatedAt + 1 }, "task.updated", "Board changed", {
        fields: ["placement"],
      });
    },
    /**
     * Replaces a model alias with the exact model that ran, so later turns stay on it.
     */
    recordModel(id: string, model: string) {
      const previous = tasks.get(id);
      if (!previous || previous.model === model) return;
      commit(touch(previous, { ...previous, model }), "task.updated", "Task model recorded", {
        fields: ["model"],
      });
    },
    archive(id: string): Task {
      return transaction(db, () => {
        const previous = requireTask(id);
        const deletedAt = Math.max(now(), previous.updatedAt + 1);
        return commit(
          touch(previous, { ...previous, deletedAt }),
          "task.archived",
          "Task archived",
          {},
        );
      });
    },
  };
}

export type TasksService = ReturnType<typeof createTasksService>;
