import type { WorkspaceState } from "#api";
import type { BoardLayout, Task } from "#schema";

import { resolveColumn } from "../../../shared/board-layout";

import { statusLabels } from "../board/task-display";

export interface ToastNotice {
  message: string;
  description?: string;
  /** The task a click opens. Absent when the toast covers several tasks. */
  taskId?: string;
  attention?: boolean;
}

export interface TaskOutcome {
  task: Pick<Task, "id" | "title">;
  action: string;
  attention?: boolean;
}

export function statusOutcome(previous: Task, saved: Task, retry = false): TaskOutcome | undefined {
  if (previous.status === saved.status) return;
  const action =
    saved.status === "queued"
      ? retry
        ? "queued for retry"
        : "queued"
      : `moved to ${statusLabels[saved.status]}`;
  return { task: saved, action };
}

/** Reports the actual column after an arrival action, including moves that kept the same status. */
export function columnMoveOutcome(
  layout: BoardLayout,
  previous: Task,
  saved: Task,
): TaskOutcome | undefined {
  if (previous.status !== "queued" && saved.status === "queued")
    return statusOutcome(previous, saved, previous.status === "needs_input");
  const column = resolveColumn(layout, saved);
  if (resolveColumn(layout, previous).id === column.id) return;
  return { task: saved, action: `moved to ${column.name}` };
}

/** `movedTo` names the column a merge button sent the task to, when that isn't where it was. */
export function mergeOutcome(
  previous: Task,
  saved: Task,
  workspace: WorkspaceState,
  movedTo?: string,
): TaskOutcome {
  if (workspace.failedCheck || workspace.error)
    return { task: saved, action: "merge needs attention", attention: true };
  if (workspace.phase === "merged") {
    if (movedTo !== undefined) return { task: saved, action: `merged · Moved to ${movedTo}` };
    if (previous.status !== "done" && saved.status === "done")
      return { task: saved, action: "moved to Done" };
    return {
      task: saved,
      action: saved.status === "pending_approval" ? "merged · Ready to verify" : "merged",
    };
  }
  return { task: saved, action: `merge ended · ${statusLabels[saved.status]}` };
}

export function taskToast({ task, action, attention }: TaskOutcome): ToastNotice {
  return {
    message: action.charAt(0).toUpperCase() + action.slice(1),
    description: task.title,
    taskId: task.id,
    ...(attention && { attention }),
  };
}

export function batchToast(outcomes: readonly TaskOutcome[]): ToastNotice | undefined {
  if (outcomes.length === 0) return;
  if (outcomes.length === 1) return taskToast(outcomes[0]!);
  const counts = new Map<string, number>();
  for (const { action } of outcomes) counts.set(action, (counts.get(action) ?? 0) + 1);
  return {
    message: Array.from(counts, ([action, count]) =>
      action === "merge started"
        ? `${count} ${count === 1 ? "merge" : "merges"} started`
        : `${count} ${count === 1 ? "task" : "tasks"} ${action}`,
    ).join(" · "),
    ...(outcomes.some(({ attention }) => attention) && { attention: true }),
  };
}
