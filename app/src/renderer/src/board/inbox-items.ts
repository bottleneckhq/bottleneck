import type { Run, Task } from "#schema";

import { needsInputLabels } from "./task-display";
import type { TaskActivityPreview } from "./activity-preview";

export interface InboxItem {
  id: string;
  task: Task;
  label: string;
  time: number;
  active: boolean;
  /** The task's finished runs. Reading the item reads these too. */
  runIds: string[];
  taskUpdateId?: string;
}

const outcomes = {
  completed: "Completed",
  error: "Run failed",
  crashed: "Run interrupted",
  timeout: "Timed out",
  budget_exceeded: "Budget exceeded",
};

/** One item per task. Rebuild from the same snapshot as the board, including turns missed between refreshes. */
export function inboxItems(tasks: Task[], runs: Run[], previews: Map<string, TaskActivityPreview>) {
  const byTask = new Map(tasks.map((task) => [task.id, task]));
  // runs.list is oldest first. A current review or failure belongs on its run's row.
  const latest = new Map(runs.map((run) => [run.taskId, run]));
  const finished = new Map<string, Run[]>();
  for (const run of runs) {
    if (!run.exitReason || run.exitReason === "cancelled") continue;
    const earlier = finished.get(run.taskId);
    if (earlier) earlier.push(run);
    else finished.set(run.taskId, [run]);
  }
  const runIds = (taskId: string) => finished.get(taskId)?.map((run) => run.id) ?? [];
  const items: InboxItem[] = [];
  const represented = new Set<string>();
  for (const [taskId, taskRuns] of finished) {
    const task = byTask.get(taskId);
    const run = taskRuns.at(-1)!;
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
    items.push({
      id: run.id,
      task,
      label,
      active,
      time: run.timing.finishedAt ?? run.updatedAt,
      runIds: runIds(taskId),
    });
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
    const taskUpdateId = inboxTaskUpdateId(task);
    const label =
      task.status === "pending_approval"
        ? "Ready for review"
        : failure
          ? "Failed to start"
          : task.needsInputReason
            ? needsInputLabels[task.needsInputReason]
            : "Needs input";
    represented.add(task.id);
    // A second permission request can arrive without leaving needs_input.
    items.push({
      id: failure?.id ?? (waiting ? waiting.id + ":" + waiting.updatedAt : taskUpdateId),
      ...(failure ? { taskUpdateId } : {}),
      task,
      label,
      active: true,
      time: failure?.time ?? waiting?.updatedAt ?? task.updatedAt,
      runIds: runIds(task.id),
    });
  }
  // A task that needs attention isn't listed in the history too.
  return items
    .filter((item) => item.active || !represented.has(item.task.id))
    .sort((a, b) => b.time - a.time || b.id.localeCompare(a.id));
}

/** The IDs to record when an item is read. */
export function inboxItemIds(item: InboxItem): string[] {
  return [item.id, ...item.runIds.filter((id) => id !== item.id)];
}

function inboxTaskUpdateId(task: Task): string {
  return task.id + ":" + task.updatedAt;
}

export function inboxIdsForTask(
  task: Task,
  items: InboxItem[],
  previews: Map<string, TaskActivityPreview>,
): string[] {
  const ids = items.filter((item) => item.task.id === task.id).flatMap(inboxItemIds);
  // A start failure's event ID can arrive after its task status is already visible.
  if (task.status === "needs_input" && !previews.has(task.id)) ids.push(inboxTaskUpdateId(task));
  return ids;
}

export function isInboxItemRead(item: InboxItem, read: ReadonlySet<string>): boolean {
  return read.has(item.id) || (item.taskUpdateId !== undefined && read.has(item.taskUpdateId));
}

export function readInboxIds(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [],
  );
}
