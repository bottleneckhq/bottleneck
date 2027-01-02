import type { Task } from "#schema";

/**
 * Groups items into the steps to do them in: each goes right after the last one it needs, so a
 * step's items can run at the same time. Needs outside the list are ignored. `looped` holds the
 * items that can never come up, because they need each other.
 */
export function arrangeSteps<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  needsOf: (item: T) => readonly string[],
): { steps: T[][]; looped: T[] } {
  const steps: T[][] = [];
  let left = [...items];
  while (left.length > 0) {
    const waiting = new Set(left.map(idOf));
    const step = left.filter((item) => !needsOf(item).some((id) => waiting.has(id)));
    if (step.length === 0) break;
    steps.push(step);
    const placed = new Set(step);
    left = left.filter((item) => !placed.has(item));
  }
  return { steps, looped: left };
}

/** An epic's tasks in the order to do them, or null when nobody has said what depends on what. */
export function planSteps(tasks: readonly Task[]): Task[][] | null {
  if (!tasks.some((task) => task.dependsOn)) return null;
  const ordered = [...tasks].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const { steps, looped } = arrangeSteps(
    ordered,
    ({ id }) => id,
    ({ dependsOn }) => dependsOn ?? [],
  );
  // The app refuses loops, but records from elsewhere could hold one. Never hide those tasks.
  return looped.length > 0 ? [...steps, looped] : steps;
}

/**
 * The unfinished tasks each draft waits for. Empty means its prerequisites are done; a draft whose
 * order nobody has set is left out. A prerequisite counts until it is done, since its work isn't
 * merged before that. An archived one, missing from `tasks`, no longer counts.
 */
export function prerequisitesLeft(tasks: readonly Task[]): Map<string, Task[]> {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const left = new Map<string, Task[]>();
  for (const { id, status, dependsOn } of tasks) {
    if (status !== "draft" || !dependsOn) continue;
    left.set(
      id,
      dependsOn.flatMap((other) => {
        const task = byId.get(other);
        return task && task.status !== "done" ? [task] : [];
      }),
    );
  }
  return left;
}

/** Whether a task needs another one, directly or through the ones between them. */
export function reaches(
  from: string,
  to: string,
  needsOf: (id: string) => readonly string[],
): boolean {
  const seen = new Set<string>();
  const queue = [from];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...needsOf(id));
  }
  return false;
}
