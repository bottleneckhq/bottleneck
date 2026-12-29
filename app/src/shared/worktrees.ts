import type { WorkspaceState } from "#api";
import type { Task, TaskStatus } from "#schema";

/** A stopped task, or one that needs input, can still merge changes saved in its worktree. */
export const canMergeWorktree = (status: TaskStatus, unmerged: boolean) =>
  status === "pending_approval" ||
  status === "done" ||
  ((status === "draft" || status === "needs_input") && unmerged);

type FinishingTask = Pick<Task, "status"> & Partial<Pick<Task, "needsInputReason">>;

/**
 * Whether this task's worktree can be merged now, even if nothing in it changed. A task waiting on
 * a permission still has a live run, which must end first.
 */
export const isMergeable = (task: FinishingTask, workspace: WorkspaceState | null | undefined) =>
  task.status !== "done" &&
  task.needsInputReason !== "permission" &&
  workspace?.phase === "ready" &&
  canMergeWorktree(task.status, workspace.unmerged);

/**
 * Whether marking the task done now would lose work: saved changes, ones that couldn't be saved,
 * or ones an agent waiting on a permission hasn't saved yet.
 */
export const discardsWork = (task: FinishingTask, workspace: WorkspaceState | null | undefined) =>
  task.status !== "done" &&
  workspace != null &&
  (workspace.unmerged ||
    (workspace.phase === "ready" &&
      (workspace.error !== null || task.needsInputReason === "permission")));

/** Why a task wasn't marked done. The renderer recognizes it, and asks before trying again. */
export const unmergedWorkError =
  "This task has unmerged changes, which marking it done would delete. Merge it first, or choose “Done without merging” in its task actions.";

/** Project setting: whether its tasks use Git worktrees, and how to prepare and check one. */
export const worktreeConfigKey = "execution.worktree";
/** Project-scoped override for one task; unset follows the project. */
export const taskWorktreeKey = (taskId: string) => `tasks.${taskId}.worktree`;

/** The longest commit message a merge accepts. */
export const commitMessageLimit = 200;

/** How to prepare and check one directory's worktree. */
export type WorktreeSetup = {
  /** Git-ignored files to copy from the original folder, relative to it, such as `.env`. */
  copyFiles: string[];
  /** Runs in each new worktree, such as `pnpm install`. Empty runs nothing. */
  setupCommand: string;
  /** Must succeed before a task merges, such as `pnpm test`. Empty runs nothing. */
  checkCommand: string;
};

/** The project folder's setup, and each extra directory's by its folder name, such as `api`. */
export interface WorktreeConfig extends WorktreeSetup {
  conventionalCommits: boolean;
  enabled: boolean;
  directories: Record<string, WorktreeSetup>;
}

const defaultSetup: WorktreeSetup = { copyFiles: [], setupCommand: "", checkCommand: "" };
export const defaultWorktreeConfig: WorktreeConfig = {
  conventionalCommits: false,
  enabled: false,
  ...defaultSetup,
  directories: {},
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function readSetup(fields: Record<string, unknown>): WorktreeSetup {
  const text = (key: string) => (typeof fields[key] === "string" ? fields[key].trim() : "");
  return {
    copyFiles: Array.isArray(fields["copyFiles"])
      ? fields["copyFiles"].flatMap((path) =>
          typeof path === "string" && path.trim() ? [path.trim()] : [],
        )
      : [],
    setupCommand: text("setupCommand"),
    checkCommand: text("checkCommand"),
  };
}

/** Settings values are JSON; a missing or invalid field falls back to its default. */
export function readWorktreeConfig(value: unknown): WorktreeConfig {
  if (!isRecord(value)) return defaultWorktreeConfig;
  const directories = isRecord(value["directories"]) ? value["directories"] : {};
  return {
    conventionalCommits: value["conventionalCommits"] === true,
    enabled: value["enabled"] === true,
    ...readSetup(value),
    directories: Object.fromEntries(
      Object.entries(directories).flatMap(([name, setup]) =>
        isRecord(setup) ? [[name, readSetup(setup)]] : [],
      ),
    ),
  };
}

/** One directory's setup; without a name, the project folder's. */
export function worktreeSetup(config: WorktreeConfig, directory?: string): WorktreeSetup {
  if (directory === undefined) return config;
  return Object.hasOwn(config.directories, directory)
    ? config.directories[directory]!
    : defaultSetup;
}
