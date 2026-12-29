import type { BoardLayout, ButtonAction, Task } from "#schema";

import {
  buttonLabel,
  describeButton,
  findColumn,
  mainButton,
  resolveColumn,
} from "../../../shared/board-layout";

/** A button at the bottom of task detail, from the ones chosen for the task's column. */
export interface TaskButton {
  /** The column it moves the task to. */
  to: string;
  label: string;
  action: ButtonAction;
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
    canMerge,
    answering,
  }: {
    /** The task can be marked done as it is. */
    canFinish: boolean;
    /** The task has saved changes that can be merged. */
    canMerge: boolean;
    /** The agent is waiting for an answer, which continues its run. */
    answering: boolean;
  },
): TaskButton[] {
  if (task.conversation) return [];
  const running = task.status === "working" || task.status === "queued";
  const done = task.status === "done";
  const column = resolveColumn(layout, task);
  const chosen = mainButton(column);
  // Once there is nothing to merge, the next step is marking the task done.
  const main =
    chosen?.action === "merge" && !canMerge
      ? (column.buttons.find(({ action }) => action === "finish") ?? chosen)
      : chosen;
  return column.buttons.flatMap((button) => {
    const target = findColumn(layout, button.to);
    if (!target) return [];
    const { action } = button;
    if (action === "merge" && !canMerge) return [];
    if (action === "finish" && !canFinish && !done) return [];
    if (action === "run" && (running || answering)) return [];
    return [
      {
        to: button.to,
        // A finished task only moves, so its button can't promise to finish it.
        label:
          done && action === "finish" ? (button.label ?? target.name) : buttonLabel(layout, button),
        action,
        description: describeButton(layout, column.id, button),
        // While the main button can't act, no other but Done takes its shortcut.
        main: button === main,
      },
    ];
  });
}
