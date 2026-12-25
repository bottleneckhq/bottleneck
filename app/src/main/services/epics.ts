import type { Operations } from "#api";
import { GENERAL_PROJECT_ID, type Task } from "#schema";
import type { z } from "zod";

import { ApiError } from "../ipc/router.js";
import type { TasksService } from "./tasks.js";

type Input<N extends keyof Operations> = z.output<Operations[N]["input"]>;

const invalid = (message: string) => new ApiError("invalid_input", message);

/** An epic is a card that groups tasks in its project. The tasks themselves are ordinary. */
export function createEpicsService(tasks: TasksService) {
  function epic(id: string): Task {
    const task = tasks.get(id);
    if (!task.epic) throw invalid("Choose an epic card.");
    return task;
  }

  return {
    create(input: Input<"epics.create">) {
      if (input.projectId === GENERAL_PROJECT_ID) throw invalid("Choose a project for this epic.");
      return { task: tasks.create(input, { epic: {} }) };
    },
    update({ id, title, body }: Input<"epics.update">) {
      return { task: tasks.save({ ...epic(id), title, body }, "Epic updated") };
    },
    addTask({ id, title, body }: Input<"epics.addTask">) {
      const { projectId } = epic(id);
      return { task: tasks.create({ projectId, title, body }, { epicId: id }) };
    },
    setTask({ taskId, epicId }: Input<"epics.setTask">) {
      const task = tasks.get(taskId);
      const ungrouped = { ...task };
      delete ungrouped.epicId;
      if (task.epic) throw invalid("An epic cannot belong to another epic.");
      if (epicId && epic(epicId).projectId !== task.projectId)
        throw invalid("Choose a task in the epic’s project.");
      return {
        task: tasks.save(
          epicId ? { ...task, epicId } : ungrouped,
          epicId ? "Added to epic" : "Removed from epic",
        ),
      };
    },
  };
}

export type EpicsService = ReturnType<typeof createEpicsService>;
