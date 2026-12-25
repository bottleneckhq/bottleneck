import type { AgentProvider, Task } from "#schema";

import type { Database } from "../db/connection.js";
import { createRunsRepository } from "../repositories/runs.js";
import { isExternal } from "../services/external-runs.js";
import { replyPrompt } from "./reply-prompt.js";

function lastStart(db: Database, taskId: string) {
  return db
    .prepare(
      "SELECT id, run_id, data FROM events WHERE task_id = ? AND kind = 'run.started' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
    )
    .get(taskId);
}

/**
 * A run's start event is the durable cursor for messages included in its turn. A message with a run
 * was typed in a terminal during that turn, so the agent already has it.
 */
export function pendingReplies(db: Database, taskId: string): string[] {
  const start = lastStart(db, taskId);
  return db
    .prepare(
      "SELECT message, data FROM events WHERE task_id = ? AND kind = 'user.message' AND run_id IS NULL AND deleted_at IS NULL AND id > ? ORDER BY id",
    )
    .all(taskId, start?.["id"] ?? "")
    .map((row) => replyPrompt(row["message"], row["data"]));
}

/** Answers a question whose run was paused, so that run's prompt already reached the session. */
export const pausedAnswer = { answersPausedQuestion: true };

function answersPausedQuestion(db: Database, taskId: string): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM events WHERE task_id = ? AND kind = 'user.message' AND deleted_at IS NULL AND id > ? AND json_extract(data, '$.answersPausedQuestion') = 1 LIMIT 1",
      )
      .get(taskId, lastStart(db, taskId)?.["id"] ?? ""),
  );
}

/** Images sent with the original prompt, or with the replies after the last turn started. */
function turnAttachments(db: Database, taskId: string, scope: "original" | "pending" | "all") {
  const owner =
    scope === "all"
      ? ""
      : scope === "original"
        ? " AND json_extract(data, '$.eventId') IS NULL"
        : " AND json_extract(data, '$.eventId') > ?";
  return db
    .prepare(
      `SELECT id FROM artifacts WHERE task_id = ? AND kind = 'attachment' AND deleted_at IS NULL${owner} ORDER BY id`,
    )
    .all(taskId, ...(scope === "pending" ? [String(lastStart(db, taskId)?.["id"] ?? "")] : []))
    .map((row) => String(row["id"]));
}

export function taskTurnState(
  db: Database,
  taskId: string,
  deviceId: string,
  provider: AgentProvider,
) {
  const runs = createRunsRepository(db);
  const start = lastStart(db, taskId);
  const previous = start ? runs.get(String(start["run_id"])) : null;
  const data = start ? (JSON.parse(String(start["data"])) as Record<string, unknown>) : {};
  const pending = pendingReplies(db, taskId);
  const retry =
    data["continuation"] === true &&
    previous?.exitReason !== "completed" &&
    // A terminal's prompt already reached the session, so a reply doesn't need to repeat it.
    !(previous && isExternal(previous) && pending.length > 0) &&
    !answersPausedQuestion(db, taskId);
  const continuation = pending.length > 0 || retry;
  const sessionId =
    previous?.deviceId === deviceId && previous.provider === provider ? previous.sessionId : null;
  return { data, pending, retry, continuation, sessionId, previous };
}

export function taskTurn(db: Database, task: Task, deviceId: string, provider: AgentProvider) {
  const state = taskTurnState(db, task.id, deviceId, provider);
  const { data, pending, retry, continuation } = state;
  const sessionId = continuation ? state.sessionId : null;
  // The title only labels the card. Tasks started from the CLI with a short prompt keep it there.
  const original = task.body.trim() ? task.body : task.title;
  let prompt = original;
  let attachmentIds = turnAttachments(db, task.id, "original");
  if (continuation) {
    if (sessionId) {
      prompt = [retry && typeof data["prompt"] === "string" ? data["prompt"] : "", ...pending]
        .filter(Boolean)
        .join("\n\n");
      const retried =
        retry && Array.isArray(data["attachmentIds"]) ? data["attachmentIds"].map(String) : [];
      attachmentIds = [...retried, ...turnAttachments(db, task.id, "pending")];
    } else {
      attachmentIds = turnAttachments(db, task.id, "all");
      // If no provider session was saved, reconstruct the conversation from persisted text.
      const rows = db
        .prepare(
          "SELECT kind, message, data FROM events WHERE task_id = ? AND kind IN ('user.message', 'user.answer', 'agent.message') AND deleted_at IS NULL ORDER BY id",
        )
        .all(task.id);
      if (provider === "opencode" && rows.some((row) => row["kind"] === "agent.message"))
        throw new Error(
          "The OpenCode session is unavailable on this device. Start a new task to continue.",
        );
      // Google's replies on agy's terms object to replayed history, so fail visibly instead.
      if (provider === "antigravity" && rows.some((row) => row["kind"] === "agent.message"))
        throw new Error(
          "This task's Antigravity session is not available on this device. Start a new task to continue.",
        );
      const history = rows.map(
        (row) =>
          `${row["kind"] === "agent.message" ? "Agent" : "You"}: ${replyPrompt(row["message"], row["data"])}`,
      );
      prompt = [original, ...history].join("\n\n");
    }
  }
  return {
    prompt,
    attachmentIds,
    continuation,
    ...(sessionId ? { resumeSessionId: sessionId } : {}),
    /** Whether the session being resumed started in the bot's folder rather than General's. */
    inBotFolder: data["botFolder"] === true,
  };
}
