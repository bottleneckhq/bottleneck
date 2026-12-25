import type { TaskChanges, WorkspaceState } from "#api";
import type { Task } from "#schema";
import { canMergeWorktree } from "../../../shared/worktrees";

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

/**
 * How the shell names one of a task's directories. `directory` is null for the project folder,
 * which is named from `projectPath` once that is known.
 */
export const directoryLabel = (directory: string | null, projectPath?: string) =>
  directory ?? ((projectPath && folderName(projectPath)) || "Project folder");

/** Joins names as a sentence does: `a`, `a and b`, or `a, b, and c`. */
export const listNames = (names: Iterable<string>) =>
  new Intl.ListFormat("en").format(new Set(names));

/** Where a test merge finds conflicts, in each of the task's directories. */
export const conflictsIn = ({ directories, branch, conflicts }: TaskChanges) =>
  (directories.length > 0 ? directories : [{ directory: null, branch, conflicts }]).flatMap(
    ({ directory, branch, conflicts }) =>
      branch && conflicts?.length ? [{ directory, branch, conflicts }] : [],
  );

type Status = Pick<Task, "status">;

export const isMerging = (workspace: WorkspaceState | null | undefined) =>
  workspace?.phase === "merging" || workspace?.phase === "checking";

/**
 * Finishing this task first merges its worktree; other tasks are simply marked done. A task
 * waiting on a permission still has a live run, which must end before it can merge.
 */
export const mergesWhenDone = (
  task: Status & Partial<Pick<Task, "needsInputReason">>,
  workspace: WorkspaceState | null | undefined,
) =>
  task.status !== "done" &&
  task.needsInputReason !== "permission" &&
  workspace?.phase === "ready" &&
  canMergeWorktree(task.status, workspace.unmerged);

export const discardWarning =
  "Finish without merging? This task's worktree and branch will be deleted, and its unmerged changes will be lost.";

/**
 * Whether marking the task done now would lose work: saved changes, ones that couldn't be saved,
 * or ones an agent waiting on a permission hasn't saved yet.
 */
export const discardsWork = (
  task: Status & Partial<Pick<Task, "needsInputReason">>,
  workspace: WorkspaceState | null | undefined,
) =>
  task.status !== "done" &&
  workspace != null &&
  (workspace.unmerged ||
    (workspace.phase === "ready" &&
      (workspace.error !== null || task.needsInputReason === "permission")));

/** A short card label for worktree states the status column doesn't show. */
export function workspaceLabel(task: Status, workspace: WorkspaceState): string | null {
  if (workspace.phase === "preparing") return "Setting up worktree";
  if (workspace.phase === "merging") return "Merging";
  if (workspace.phase === "checking") return "Running check";
  if (workspace.failedCheck) return "Check failed";
  if (task.status === "pending_approval" && workspace.error) return "Worktree error";
  if (
    (task.status === "pending_approval" || task.status === "done") &&
    workspace.phase === "ready" &&
    workspace.unmerged
  )
    return "Unmerged";
  return null;
}

/** Progress for a worktree operation in task detail. */
export function workspaceProgress(workspace: WorkspaceState): string | null {
  switch (workspace.phase) {
    case "preparing":
      return "Setting up the worktree…";
    case "merging": {
      const targets = workspace.directories.map(({ targetBranch }) => targetBranch);
      return `Merging into ${targets.length > 0 ? listNames(targets) : workspace.targetBranch}…`;
    }
    case "checking":
      return "Running the project's check…";
    case "none":
    case "ready":
    case "merged":
      return null;
  }
}
