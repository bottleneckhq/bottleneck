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
/** App setting: the `WorktreeConfig` that new projects start with, without any extra directories. */
export const projectDefaultsKey = "projects.defaults";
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

/** An extra directory's settings. The project folder's default branch is `Project.defaultBranch`. */
export type DirectoryConfig = WorktreeSetup & {
  /** Where its new epic branches and tasks start, instead of the repository's own. May be empty. */
  defaultBranch: string;
};

/** The project folder's setup, and each extra directory's by its folder name, such as `api`. */
export interface WorktreeConfig extends WorktreeSetup {
  conventionalCommits: boolean;
  /** Names task branches like `feature/add-search-1a2b3c4d` instead of `bottleneck/…`. */
  conventionalBranches: boolean;
  /** Suggests a name when an epic gets a branch, such as `epic/{title}`. Empty suggests none. */
  epicBranchPattern: string;
  enabled: boolean;
  directories: Record<string, DirectoryConfig>;
}

const defaultSetup: WorktreeSetup = { copyFiles: [], setupCommand: "", checkCommand: "" };
export const defaultWorktreeConfig: WorktreeConfig = {
  conventionalCommits: false,
  conventionalBranches: false,
  epicBranchPattern: "",
  enabled: false,
  ...defaultSetup,
  directories: {},
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const readText = (fields: Record<string, unknown>, key: string) =>
  typeof fields[key] === "string" ? fields[key].trim() : "";

function readSetup(fields: Record<string, unknown>): WorktreeSetup {
  return {
    copyFiles: Array.isArray(fields["copyFiles"])
      ? fields["copyFiles"].flatMap((path) =>
          typeof path === "string" && path.trim() ? [path.trim()] : [],
        )
      : [],
    setupCommand: readText(fields, "setupCommand"),
    checkCommand: readText(fields, "checkCommand"),
  };
}

/** Starts the name of every branch Bottleneck creates for a task, unless they are conventional. */
export const taskBranchPrefix = "bottleneck/";

/** Lowercase words joined by hyphens, for branch and folder names. */
export function slug(text: string, length: number, fallback = "task"): string {
  const words = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, length)
    .replace(/^-+|-+$/g, "");
  return words || fallback;
}

const epicTitle = "{title}";

/** Why a pattern can't name epic branches, or null. Git checks the final name when it is used. */
export function epicBranchPatternError(pattern: string): string | null {
  const text = pattern.trim();
  if (!text) return null;
  if (!text.includes(epicTitle))
    return `Include ${epicTitle} in the epic branch name, such as epic/${epicTitle}.`;
  if (text.startsWith(taskBranchPrefix))
    return `The ${taskBranchPrefix} prefix is reserved for task branches.`;
  const name = text.replaceAll(epicTitle, "x");
  if (
    name.length > 100 ||
    !/^[\w./+#@=-]+$/.test(name) ||
    /^[-/.]|[/.]$|\/\/|\.\.|\/\.|\.lock(?:\/|$)/.test(name)
  )
    return "The epic branch name has characters Git branches can't use.";
  return null;
}

/** The branch name a project's pattern gives an epic, or an empty string without a pattern. */
export const epicBranchName = (pattern: string, title: string) =>
  pattern.replaceAll(epicTitle, slug(title, 60, "epic"));

/** Settings values are JSON; a missing or invalid field falls back to its default. */
export function readWorktreeConfig(value: unknown): WorktreeConfig {
  if (!isRecord(value)) return defaultWorktreeConfig;
  const pattern = value["epicBranchPattern"];
  const directories = isRecord(value["directories"]) ? value["directories"] : {};
  return {
    conventionalCommits: value["conventionalCommits"] === true,
    conventionalBranches: value["conventionalBranches"] === true,
    epicBranchPattern:
      typeof pattern === "string" && !epicBranchPatternError(pattern) ? pattern.trim() : "",
    enabled: value["enabled"] === true,
    ...readSetup(value),
    directories: Object.fromEntries(
      Object.entries(directories).flatMap(([name, setup]) =>
        isRecord(setup)
          ? [[name, { ...readSetup(setup), defaultBranch: readText(setup, "defaultBranch") }]]
          : [],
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

/** The default branch set for an extra directory, by its folder name, or null to use Git's. */
export const directoryBranch = (config: WorktreeConfig, directory: string): string | null =>
  (Object.hasOwn(config.directories, directory) && config.directories[directory]!.defaultBranch) ||
  null;
