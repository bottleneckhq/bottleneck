import type { Run, Task } from "#schema";

import { agentOutcome, type TaskOutcome } from "./task-toasts";

/** Compares each refresh of the board with the tasks it last showed, to tell when agents stop. */
export function createAgentWatch() {
  /** Null until the board loads, so tasks that were already waiting aren't news. */
  let shown: ReadonlyMap<string, Task> | null = null;
  return {
    /**
     * Records a task the user saved. Unless the save set its status, an agent that stopped just
     * before it is still news, so the next refresh reports it.
     */
    saved(task: Task, setsStatus: boolean) {
      if (shown && (setsStatus || !shown.has(task.id))) shown = new Map(shown).set(task.id, task);
    },
    /** Returns the agents that stopped since the last refresh. `runs` is oldest first. */
    refreshed(tasks: readonly Task[], runs: readonly Run[]): TaskOutcome[] {
      const previous = shown;
      shown = new Map(tasks.map((task) => [task.id, task]));
      if (!previous) return [];
      const latestRuns = new Map(runs.map((run) => [run.taskId, run]));
      return tasks.flatMap(
        (task) => agentOutcome(previous.get(task.id), task, latestRuns.get(task.id)) ?? [],
      );
    },
  };
}
