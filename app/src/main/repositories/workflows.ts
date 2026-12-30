import { boardLayoutSchema, uuidV7Schema, workflowNameSchema, type BoardLayout } from "#schema";

import {
  boardLayoutKey,
  previousBoardLayoutKey,
  readLayout,
  upgradeLayout,
} from "../../shared/board-layout.js";
import { projectGroupsSetting, readProjectGroups } from "../../shared/project-groups.js";
import {
  readAssignments,
  workflowAssignmentsKey,
  workflowIdFor,
  workflowKeyPrefix,
} from "../../shared/workflows.js";
import type { Database } from "../db/connection.js";
import { createSettingsRepository } from "./settings.js";

/** Reads the workflows, and which one each project uses. The board service writes them. */
export function createWorkflowsRepository(db: Database) {
  const settings = createSettingsRepository(db);
  const value = (key: string): unknown => {
    const setting = settings.find({ scope: "app", projectId: null, key });
    return setting?.deletedAt === null ? setting.value : null;
  };
  const readPrevious = (saved: unknown): BoardLayout | null => {
    const parsed = boardLayoutSchema.safeParse(upgradeLayout(saved));
    return parsed.success ? parsed.data : null;
  };

  /** The Default workflow. */
  const main = () => ({
    ...readLayout(value(boardLayoutKey)),
    previous: readPrevious(value(previousBoardLayoutKey)),
  });

  /** The other workflows, oldest first. */
  const list = () =>
    settings.listApp(workflowKeyPrefix).flatMap((setting) => {
      const id = setting.key.slice(workflowKeyPrefix.length);
      const saved = (setting.value ?? {}) as Record<string, unknown>;
      const name = workflowNameSchema.safeParse(saved["name"]);
      if (!uuidV7Schema.safeParse(id).success || !name.success) return [];
      return [
        {
          id,
          name: name.data,
          ...readLayout(saved["layout"]),
          previous: readPrevious(saved["previous"]),
        },
      ];
    });

  const assignments = () => readAssignments(value(workflowAssignmentsKey));
  const groups = () => readProjectGroups(value(projectGroupsSetting.key));

  /** Finds the workflow ID of any project, without reading the settings again. */
  function resolver(): (projectId: string) => string {
    const [chosen, saved] = [assignments(), groups()];
    const known = new Set(list().map(({ id }) => id));
    return (projectId) => workflowIdFor(projectId, chosen, saved, known);
  }

  return {
    main,
    list,
    assignments,
    groups,
    resolver,
    /** The columns and rules that a project's tasks follow. */
    layoutFor(projectId: string): BoardLayout {
      const id = resolver()(projectId);
      return (list().find((item) => item.id === id) ?? main()).layout;
    },
  };
}
