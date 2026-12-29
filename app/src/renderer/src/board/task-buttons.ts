import type { BoardLayout, ColumnArrival, Task } from "#schema";

import {
  buttonLabel,
  describeButton,
  findColumn,
  mainButton,
  resolveColumn,
} from "../../../shared/board-layout";

/** A button at the bottom of task detail, from the ones chosen for the task's column. */
export interface TaskButton {
  /** The column it moves the task to, whose arrival action does the work. */
  to: string;
  label: string;
  action: ColumnArrival["action"];
  description: string;
  /** Highlighted, and pressed with ⌘⇧↵. */
  main: boolean;
}

/** The buttons of the task's column that can do something for it now. */
export function taskButtons(
  layout: BoardLayout,
  task: Pick<Task, "status" | "placement" | "conversation">,
  {
    canFinish,
    unmerged,
    answering,
  }: {
    /** The task can be merged or marked done as it is. */
    canFinish: boolean;
    /** Finishing the task merges saved changes. */
    unmerged: boolean;
    /** The agent is waiting for an answer, which continues its run. */
    answering: boolean;
  },
): TaskButton[] {
  if (task.conversation) return [];
  const running = task.status === "working" || task.status === "queued";
  const done = task.status === "done";
  const column = resolveColumn(layout, task);
  const main = mainButton(column);
  return column.buttons.flatMap((button) => {
    const target = findColumn(layout, button.to);
    if (!target) return [];
    const { action } = target.arrival;
    if (action === "finish" && !canFinish && !done) return [];
    if (action === "run" && (running || answering)) return [];
    return [
      {
        to: button.to,
        // A finished task only moves, so its button can't promise to finish it.
        label:
          done && action === "finish"
            ? (button.label ?? target.name)
            : buttonLabel(layout, button, unmerged),
        action,
        description: describeButton(layout, button),
        // While the main button can't act, no other takes its shortcut.
        main: button === main,
      },
    ];
  });
}
