import type { Event, Run, Task } from "#schema";

import { formatTaskReference } from "../../shared/task-references.js";
import type { Database } from "../db/connection.js";
import { createEventsRepository } from "../repositories/events.js";
import { createRunsRepository } from "../repositories/runs.js";
import { forkPrompt } from "./handoff.js";

/** The task a fork came from, which may be archived or deleted since. */
interface ForkSource {
  id: string;
  /** What the source was asked first. */
  request: string;
  /** It is the conversation with Bot, which isn't on the board. */
  conversation: boolean;
  response: Event;
  run: Run;
}

export function forkSource(
  db: Database,
  { forkedFrom }: Pick<Task, "forkedFrom">,
): ForkSource | null {
  if (!forkedFrom) return null;
  const { taskId, eventId } = forkedFrom;
  const row = db.prepare("SELECT title, body, extra FROM tasks WHERE id = ?").get(taskId);
  const response = createEventsRepository(db).get(eventId);
  const run = response?.runId ? createRunsRepository(db).get(response.runId) : null;
  if (!row || !response || !run) return null;
  const extra = JSON.parse(String(row["extra"])) as Pick<Task, "forkedFrom" | "conversation">;
  const body = String(row["body"]);
  return {
    id: taskId,
    // A fork's own request makes little sense without what came before it.
    request: extra.forkedFrom
      ? forkedRequest(db, { forkedFrom: extra.forkedFrom, body })
      : body.trim()
        ? body
        : String(row["title"]),
    conversation: extra.conversation !== undefined,
    response,
    run,
  };
}

/** A forked task's request, with its earlier conversation as text. */
export function forkedRequest(db: Database, task: Pick<Task, "forkedFrom" | "body">): string {
  const source = forkSource(db, task);
  if (!source) throw new Error("The conversation this task was forked from is unavailable.");
  const started = db
    .prepare(
      "SELECT id FROM events WHERE run_id = ? AND kind = 'run.started' AND deleted_at IS NULL",
    )
    .get(source.run.id)?.["id"];
  return forkPrompt(db, {
    taskId: source.id,
    conversation: source.conversation,
    original: source.request,
    provider: source.run.provider,
    response: source.response,
    startId: String(started ?? source.response.id),
    message: task.body,
  });
}

/** Tells a copied session what is different now. */
export function forkNote(db: Database, taskId: string, cwd: string, fromBot: boolean): string {
  // Recorded when the fork's worktree was made from the original's work.
  const hasChanges = db
    .prepare(
      "SELECT 1 FROM events WHERE task_id = ? AND kind = 'workspace.committed' AND deleted_at IS NULL LIMIT 1",
    )
    .get(taskId);
  return [
    `This conversation was forked into a new Bottleneck task. Work in ${cwd}, not in a folder used earlier in the conversation. Read files again before editing them, since they may differ from what you saw.`,
    hasChanges &&
      "The unmerged file changes made earlier in this conversation were copied to that folder, so they are already there. They count as this task's changes, including in any commit message you suggest.",
    fromBot &&
      "You are now this task's agent, not Bot: ignore earlier instructions about being Bottleneck's workspace bot, and do the work here instead of filing it as a task.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The divider shown in activity where the fork began. */
export const forkMessage = ({ id, conversation }: ForkSource, full: boolean) =>
  `Forked from ${conversation ? "Bot" : formatTaskReference(id)} · ${full ? "Kept everything" : "Recent messages"}`;
