/** `trail` holds the views the user came through to reach the task, for leaving it. */
export type TaskWorkspace = { id: string; taskId: string; trail: string[] };

export const taskWorkspaceId = (taskId: string) => `workspace:${taskId}`;

/** Open a task's workspace from the view `from`, or bring back the one already open. */
export function openTask(
  workspaces: readonly TaskWorkspace[],
  taskId: string,
  from: string,
): TaskWorkspace[] {
  const id = taskWorkspaceId(taskId);
  const trail = [...(workspaces.find((item) => item.id === from)?.trail ?? []), from];
  if (!workspaces.some((item) => item.id === id)) return [...workspaces, { id, taskId, trail }];
  // A link back to a task on the trail keeps that task's way out, so two tasks never loop.
  if (trail.includes(id)) return [...workspaces];
  return workspaces.map((item) => (item.id === id ? { ...item, trail } : item));
}

/** The last view on the trail that is still open, or the board. */
export function viewBefore({ id, trail }: TaskWorkspace, openViews: readonly string[]): string {
  return trail.filter((view) => view !== id && openViews.includes(view)).at(-1) ?? "board";
}
