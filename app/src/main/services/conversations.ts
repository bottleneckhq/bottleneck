import type { Operations } from "#api";
import { GENERAL_PROJECT_ID, uuidv7, type Task } from "#schema";
import type { z } from "zod";

import { transaction, type Database } from "../db/connection.js";
import { freshContext } from "../execution/handoff.js";
import { freshStartAt } from "../execution/resume-cache.js";
import { citedPrompt } from "../execution/reply-prompt.js";
import { pendingReplies, taskTurnState } from "../execution/task-turn.js";
import { createEventsRepository } from "../repositories/events.js";
import { createRunsRepository } from "../repositories/runs.js";
import type { TaskRepliesService } from "./task-replies.js";
import type { TasksService } from "./tasks.js";

type Input<N extends keyof Operations> = z.output<Operations[N]["input"]>;

/**
 * The one conversation with Bottleneck's own agent. It is a marked task in General, so runs,
 * replies, sessions, and usage work as they do for tasks. Deleting it starts over. It can move to a
 * new provider session along the way, which gets the recent messages but not the tool output.
 */
export function createConversationsService(
  db: Database,
  deviceId: string,
  tasks: TasksService,
  replies: TaskRepliesService,
  now = Date.now,
) {
  const runs = createRunsRepository(db);
  const events = createEventsRepository(db);
  const current = (): Task | null =>
    tasks
      .list({ projectId: GENERAL_PROJECT_ID })
      .filter((task) => task.conversation)
      .at(-1) ?? null;

  /** Whether resuming would send a large context again after its prompt cache expired. */
  function isCold({ id, status }: Task): boolean {
    if (status === "queued" || status === "working" || pendingReplies(db, id).length > 0)
      return false;
    const provider = runs.list({ taskId: id }).at(-1)?.provider;
    if (!provider) return false;
    const { sessionId } = taskTurnState(db, id, deviceId, provider);
    const freshAt = freshStartAt(db, id, deviceId, provider, sessionId);
    return freshAt !== null && now() >= freshAt;
  }

  /** Shows in the conversation where a new session began. */
  function markFresh(taskId: string, message: string) {
    const timestamp = now();
    const event = events.insert({
      id: uuidv7(),
      taskId,
      runId: null,
      kind: "agent.context_fresh",
      message,
      data: {},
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
  }

  return {
    current,
    send({
      message,
      attachments = [],
      context,
      citations = [],
      ...agent
    }: Input<"conversations.send">): Task {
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
              body: [body, citedPrompt(message, citations)].filter(Boolean).join("\n\n"),
              attachments,
              status: "queued",
            });
          // A slash command acts on the session it was typed for.
          const fresh =
            context === "new" ||
            (context !== "full" && !message.startsWith("/") && isCold(conversation));
          if (!fresh) return replies.submit({ id, message, attachments, citations });
          markFresh(id, context === "new" ? "New topic" : "Fresh session after a break");
          return replies.submit({ id, message, attachments, citations }, freshContext);
        }
        const { id } = tasks.create(
          {
            ...agent,
            projectId: GENERAL_PROJECT_ID,
            title: "Bottleneck agent",
            // An empty body would send the title as the prompt.
            body: citedPrompt(message, citations) || "See the attached images.",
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
