import { initial } from "./0001-initial.js";
import { taskTags } from "./0002-task-tags.js";
import { resumeCache } from "./0003-resume-cache.js";
import { worktreeSources } from "./0004-worktree-sources.js";

/** Append new migrations to the end. Never edit or reorder shipped ones. */
import { epics } from "./0005-epics.js";
import { simpleEpics } from "./0006-simple-epics.js";
import { taskArchive } from "./0007-task-archive.js";
import { usageHistory } from "./0008-usage-history.js";
import { epicsTable } from "./0009-epics-table.js";
import { agentSwitch } from "./0010-agent-switch.js";
import { taskForks } from "./0011-task-forks.js";

export const migrations = [
  initial,
  taskTags,
  resumeCache,
  worktreeSources,
  epics,
  simpleEpics,
  taskArchive,
  usageHistory,
  epicsTable,
  agentSwitch,
  taskForks,
];
