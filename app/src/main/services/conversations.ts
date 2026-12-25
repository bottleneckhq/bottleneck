import type { Operations } from "#api";
import { GENERAL_PROJECT_ID, type Task } from "#schema";
import type { z } from "zod";

import { transaction, type Database } from "../db/connection.js";
import { createRunsRepository } from "../repositories/runs.js";
import type { TaskRepliesService } from "./task-replies.js";
import type { TasksService } from "./tasks.js";

type Input<N extends keyof Operations> = z.output<Operations[N]["input"]>;

/**
 * The one conversation with Bottleneck's own agent. It is a marked task in General, so runs,
 * replies, sessions, and usage work as they do for tasks. Deleting it starts over.
 */
export function createConversationsService(
  db: Database,
  tasks: TasksService,
  replies: TaskRepliesService,
) {
  const runs = createRunsRepository(db);
  const current = (): Task | null =>
    tasks
      .list({ projectId: GENERAL_PROJECT_ID })
      .filter((task) => task.conversation)
      .at(-1) ?? null;

  return {
    current,
    send({ message, attachments = [], ...agent }: Input<"conversations.send">): Task {
      return transaction(db, () => {
        const conversation = current();
        if (conversation) {
          const { id, status, body } = conversation;
          // Stopped before its first run, so there is no session to reply to yet.
          if (
            status === "draft" &&
            !runs.list({ taskId: id }).some((run) => run.timing.startedAt !== null)
          )
            return tasks.update({
              id,
              body: [body, message].filter(Boolean).join("\n\n"),
              attachments,
              status: "queued",
            });
          return replies.submit({ id, message, attachments });
        }
        const { id } = tasks.create(
          {
            ...agent,
            projectId: GENERAL_PROJECT_ID,
            title: "Bottleneck agent",
            // An empty body would send the title as the prompt.
            body: message || "See the attached images.",
            attachments,
          },
          { conversation: {} },
        );
        return tasks.update({ id, status: "queued" });
      });
    },
  };
}

export type ConversationsService = ReturnType<typeof createConversationsService>;
