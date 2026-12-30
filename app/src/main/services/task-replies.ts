import type { Citation, DiffComment } from "#api";
import { uuidv7 } from "#schema";

import { transaction, type Database } from "../db/connection.js";
import { ApiError } from "../ipc/router.js";
import { createEventsRepository } from "../repositories/events.js";
import type { AttachmentsService } from "./attachments.js";
import { continueFromTerminal } from "./external-runs.js";
import type { TasksService } from "./tasks.js";

/** Replies are timeline records; they only change a task's status and activity time. */
export function createTaskRepliesService(
  db: Database,
  deviceId: string,
  tasks: TasksService,
  now = Date.now,
  attachments?: AttachmentsService,
) {
  const events = createEventsRepository(db);
  return {
    submit(
      {
        id,
        message,
        attachments: uploads = [],
        comments = [],
        citations = [],
      }: {
        id: string;
        message: string;
        attachments?: { id: string; filename: string }[];
        comments?: DiffComment[];
        citations?: Citation[];
      },
      data: Record<string, string | boolean> = {},
    ) {
      const body = message.trim();
      if (!body && uploads.length === 0 && comments.length === 0 && citations.length === 0)
        throw new ApiError("invalid_input", "Enter a reply before sending.");
      if (uploads.length > 0 && !attachments)
        throw new ApiError("not_implemented", "Image attachments are not available.");
      return transaction(db, () => {
        const task = tasks.get(id);
        if (task.deletedAt !== null) throw new ApiError("not_found", "Task not found");
        // A stopped task returns to Draft but keeps its conversation, so it can take replies.
        if (
          task.status === "draft" &&
          !db
            .prepare(
              "SELECT 1 FROM runs WHERE task_id = ? AND started_at IS NOT NULL AND deleted_at IS NULL LIMIT 1",
            )
            .get(id)
        )
          throw new ApiError("invalid_input", "Queue this task before sending a follow-up.");
        const timestamp = now();
        continueFromTerminal(db, task, deviceId, timestamp);
        const event = events.insert({
          id: uuidv7(),
          taskId: id,
          runId: null,
          kind: "user.message",
          message: body,
          data: {
            ...data,
            ...(comments.length > 0 && { comments }),
            ...(citations.length > 0 && { citations }),
          },
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
          deviceId,
        });
        db.prepare("INSERT INTO change_log (entity, entity_id, changed_at) VALUES (?, ?, ?)").run(
          "event",
          event.id,
          timestamp,
        );
        attachments?.send(id, event.id, uploads, timestamp);
        // The dispatcher picks this up after the current turn, or immediately when idle.
        const live = db
          .prepare(
            "SELECT 1 FROM runs WHERE task_id = ? AND status != 'exited' AND deleted_at IS NULL LIMIT 1",
          )
          .get(id);
        if (!live && task.status !== "working" && task.status !== "queued")
          return tasks.update({ id, status: "queued" });
        tasks.recordActivity(id);
        return tasks.get(id);
      });
    },
  };
}

export type TaskRepliesService = ReturnType<typeof createTaskRepliesService>;
