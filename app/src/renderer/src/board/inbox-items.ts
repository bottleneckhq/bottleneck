import type { Run, Task } from "#schema";

import { needsInputLabels } from "./task-display";
import type { TaskActivityPreview } from "./activity-preview";

export interface InboxItem {
  id: string;
  task: Task;
  label: string;
  time: number;
  active: boolean;
}

const outcomes = {
  completed: "Completed",
  error: "Run failed",
  crashed: "Run interrupted",
  timeout: "Timed out",
  budget_exceeded: "Budget exceeded",
};

/** Rebuild from the same snapshot as the board, including turns missed between refreshes. */
export function inboxItems(tasks: Task[], runs: Run[], previews: Map<string, TaskActivityPreview>) {
  const byTask = new Map(tasks.map((task) => [task.id, task]));
  // runs.list is oldest first. A current review or failure belongs on its run's row.
  const latest = new Map(runs.map((run) => [run.taskId, run]));
  const items: InboxItem[] = [];
  const represented = new Set<string>();
  for (const run of runs) {
    const task = byTask.get(run.taskId);
    if (!task || !run.exitReason || run.exitReason === "cancelled") continue;
    const review = run.exitReason === "completed" && task.status === "pending_approval";
    const failed =
      run.exitReason !== "completed" &&
      task.status === "needs_input" &&
      !previews.get(task.id)?.startFailure;
    const active = latest.get(task.id) === run && (review || failed);
    let label = outcomes[run.exitReason];
    if (active && review) label = "Ready for review";
    if (active && failed && task.needsInputReason && task.needsInputReason !== "question")
      label += " · " + needsInputLabels[task.needsInputReason];
    if (active) represented.add(task.id);
    items.push({ id: run.id, task, label, active, time: run.timing.finishedAt ?? run.updatedAt });
  }
  for (const task of tasks) {
    if (
      represented.has(task.id) ||
      (task.status !== "needs_input" && task.status !== "pending_approval")
    )
      continue;
    const run = latest.get(task.id);
    const failure = previews.get(task.id)?.startFailure;
    const waiting = run?.status === "needs_input" ? run : undefined;
    const label =
      task.status === "pending_approval"
        ? "Ready for review"
        : failure
          ? "Failed to start"
          : task.needsInputReason
            ? needsInputLabels[task.needsInputReason]
            : "Needs input";
    // A second permission request can arrive without leaving needs_input.
    items.push({
      id:
        failure?.id ??
        (waiting ? waiting.id + ":" + waiting.updatedAt : task.id + ":" + task.updatedAt),
      task,
      label,
      active: true,
      time: failure?.time ?? waiting?.updatedAt ?? task.updatedAt,
    });
  }
  return items.sort((a, b) => b.time - a.time || b.id.localeCompare(a.id));
}

export function readInboxIds(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [],
  );
}
