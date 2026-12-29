import type { Operations } from "#api";
import { GENERAL_PROJECT_ID, uuidv7, type Epic } from "#schema";
import type { z } from "zod";

import type { Database } from "../db/connection.js";
import { ApiError } from "../ipc/router.js";
import { createEpicsRepository } from "../repositories/epics.js";
import { createProjectsRepository } from "../repositories/projects.js";
import type { TasksService } from "./tasks.js";

type Input<N extends keyof Operations> = z.output<Operations[N]["input"]>;

const invalid = (message: string) => new ApiError("invalid_input", message);

/** An epic groups tasks in its project. The tasks themselves are ordinary. */
export function createEpicsService(
  db: Database,
  deviceId: string,
  tasks: TasksService,
  now = Date.now,
) {
  const epics = createEpicsRepository(db);
  const projects = createProjectsRepository(db);

  function epic(id: string): Epic {
    const found = epics.get(id);
    if (!found) throw new ApiError("not_found", "Epic not found");
    return found;
  }

  return {
    list(input: Input<"epics.list">) {
      return { epics: epics.list(input) };
    },
    create({ projectId, title, body }: Input<"epics.create">) {
      if (projectId === GENERAL_PROJECT_ID) throw invalid("Choose a project for this epic.");
      const project = projects.get(projectId);
      if (!project || project.deletedAt !== null)
        throw new ApiError("not_found", "Project not found");
      const timestamp = now();
      return {
        epic: epics.save({
          id: uuidv7(),
          projectId,
          title,
          body,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
          deviceId,
        }),
      };
    },
    update({ id, title, body }: Input<"epics.update">) {
      const previous = epic(id);
      const updatedAt = Math.max(now(), previous.updatedAt + 1);
      return { epic: epics.save({ ...previous, title, body, updatedAt }) };
    },
    addTask({ id, title, body }: Input<"epics.addTask">) {
      const { projectId } = epic(id);
      return { task: tasks.create({ projectId, title, body }, { epicId: id }) };
    },
    setTask({ taskId, epicId }: Input<"epics.setTask">) {
      const task = tasks.get(taskId);
      const ungrouped = { ...task };
      delete ungrouped.epicId;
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
