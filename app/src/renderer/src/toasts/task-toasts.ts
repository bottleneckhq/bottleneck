import type { WorkspaceState } from "#api";
import type { BoardLayout, Run, Task, TaskNeedsInputReason } from "#schema";

import { resolveColumn } from "../../../shared/board-layout";

import { isExternalRun, statusLabels } from "../board/task-display";

/** An action with a toast, which the user can turn off in Settings → Notifications. */
export type ToastKind =
  | "workFinished"
  | "needsAttention"
  | "queued"
  | "moved"
  | "done"
  | "archived"
  | "mergeStarted"
  | "mergeCompleted"
  | "mergeAttention"
  | "mergeEnded"
  | "draftSaveFailed";

export interface ToastNotice {
  /** Absent when the toast covers several tasks; drop the turned-off ones before batching. */
  kind?: ToastKind;
  message: string;
  description?: string;
  /** The task a click opens. Absent when the toast covers several tasks. */
  taskId?: string;
  attention?: boolean;
}

export interface TaskOutcome {
  kind: ToastKind;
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
  const kind = saved.status === "queued" || saved.status === "done" ? saved.status : "moved";
  return { kind, task: saved, action };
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
  const done = saved.status === "done" && previous.status !== "done";
  return { kind: done ? "done" : "moved", task: saved, action: `moved to ${column.name}` };
}

const needsInputActions: Record<TaskNeedsInputReason, string> = {
  question: "needs input",
  permission: "needs permission",
  auth: "needs sign-in",
  budget: "needs a budget decision",
};

/**
 * Whether a working task's agent came to need the user by itself. Runs cut short by a restart, or
 * ended by the user in a terminal, show on the board but aren't news.
 */
function askedForUser(task: Task, run: Run | undefined): boolean {
  if (!run) return false;
  if (isExternalRun(run)) return run.exitReason !== "crashed" && run.exitReason !== "cancelled";
  // The app's own live runs wait only for permission. A restart also marks a run it can't confirm
  // has ended as waiting, with another reason.
  return run.status === "exited"
    ? run.exitReason === "error"
    : task.needsInputReason === "permission";
}

/**
 * Reports an agent that stopped and left its task waiting on the user, given the task as the board
 * last showed it. The user's own moves are already on the board, so they don't count.
 */
export function agentOutcome(
  previous: Task | undefined,
  saved: Task,
  latestRun: Run | undefined,
): TaskOutcome | undefined {
  if (previous?.status !== "queued" && previous?.status !== "working") return;
  if (saved.status === "pending_approval")
    return { kind: "workFinished", task: saved, action: "ready for review" };
  if (saved.status !== "needs_input") return;
  // A queued task that couldn't start has no run of its own, so its latest one says nothing.
  if (previous.status === "working" && !askedForUser(saved, latestRun)) return;
  return {
    kind: "needsAttention",
    task: saved,
    action: needsInputActions[saved.needsInputReason ?? "question"],
    attention: true,
  };
}

/** `movedTo` names the column a merge button sent the task to, when that isn't where it was. */
export function mergeOutcome(
  previous: Task,
  saved: Task,
  workspace: WorkspaceState,
  movedTo?: string,
): TaskOutcome {
  if (workspace.failedCheck || workspace.error)
    return {
      kind: "mergeAttention",
      task: saved,
      action: "merge needs attention",
      attention: true,
    };
  if (workspace.phase === "merged") {
    const kind = "mergeCompleted";
    if (movedTo !== undefined) return { kind, task: saved, action: `merged · Moved to ${movedTo}` };
    // With nothing to merge, the toast only says that the task is done.
    if (previous.status !== "done" && saved.status === "done")
      return { kind: "done", task: saved, action: "moved to Done" };
    return {
      kind,
      task: saved,
      action: saved.status === "pending_approval" ? "merged · Ready to verify" : "merged",
    };
  }
  return { kind: "mergeEnded", task: saved, action: `merge ended · ${statusLabels[saved.status]}` };
}

export function taskToast({ kind, task, action, attention }: TaskOutcome): ToastNotice {
  return {
    kind,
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
