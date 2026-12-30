import { uuidV7Schema } from "#schema";
import { z } from "zod";

/**
 * An extra directory's folder name, such as `api`. In input, leave it out for the project folder;
 * in output, null means the project folder.
 */
export const directorySchema = z.string().min(1);

/** Where a task's agent works, and how far its changes are from its target branch. */
export const workspaceStateSchema = z.object({
  taskId: uuidV7Schema,
  /** The task runs in its own Git worktree. Can change until its first run. */
  worktree: z.boolean(),
  /**
   * The task's worktrees, the project folder's first. Each extra directory in its own Git
   * repository has one. Empty until they are created, and for a task that doesn't use them.
   */
  directories: z.array(
    z.object({
      directory: directorySchema.nullable(),
      branch: z.string(),
      targetBranch: z.string(),
      /** Its changes are on its target branch, though other directories may still be waiting. */
      merged: z.boolean(),
      /** Its branch has committed changes that its target branch does not. */
      unmerged: z.boolean(),
    }),
  ),
  /** The task's own branch, with the same name in every directory; null until it is created. */
  branch: z.string().nullable(),
  /** The branch the project folder's changes started from and merge into. */
  targetBranch: z.string().nullable(),
  /**
   * `none`: no worktree yet, or the task uses the project folder. `preparing`: creating it and
   * running setup. `ready`: can be worked in or merged. `merging` and `checking`: in progress
   * after `tasks.merge`. `merged`: every directory's changes are on its target branch, and the
   * worktrees are gone.
   */
  phase: z.enum(["none", "preparing", "ready", "merging", "checking", "merged"]),
  /** Any directory has committed changes that its target branch does not. */
  unmerged: z.boolean(),
  /** Why the last merge or save stopped; null once the next one succeeds. */
  error: z.string().nullable(),
  /**
   * The project's check failed during the last merge, with its command and the end of its output.
   * It waits in review for `tasks.resolveCheck`; a reply, a turn, or another merge also clears it.
   */
  failedCheck: z
    .object({
      command: z.string().min(1),
      output: z.string(),
      /** The extra directory whose check failed; absent for the project folder's. */
      directory: z.exactOptional(directorySchema),
    })
    .nullable(),
});
export type WorkspaceState = z.infer<typeof workspaceStateSchema>;

const lineCountSchema = z.number().int().nonnegative();
const conflictsSchema = z.array(z.string().min(1)).nullable();

/** The branch a task's work goes to, and the changed lines that are not on it yet. */
export const taskChangesSchema = z.object({
  taskId: uuidV7Schema,
  /**
   * The same fields for each of the task's worktrees, the project folder's first. The fields
   * outside this list are the project folder's alone. Before the worktrees exist, it lists the
   * ones the task will get if there will be several. Empty for a task without worktrees.
   */
  directories: z.array(
    z.object({
      directory: directorySchema.nullable(),
      branch: z.string().min(1).nullable(),
      additions: lineCountSchema,
      deletions: lineCountSchema,
      conflicts: conflictsSchema,
    }),
  ),
  /**
   * With a worktree, the branch the task merges into. Otherwise, the branch checked out in the
   * project folder. Null when there is none, such as a folder outside Git or a detached HEAD.
   */
  branch: z.string().min(1).nullable(),
  /**
   * With a worktree, the task's own changes, saved or not. Otherwise, every uncommitted change in
   * the project folder, which tasks share. Binary files count as no lines.
   */
  additions: lineCountSchema,
  deletions: lineCountSchema,
  /**
   * With a worktree, the files that would conflict if `branch` were merged into the task's saved
   * commits now; empty when it would merge cleanly. Null without a ready, unmerged worktree, when
   * `branch` is gone, or when Git can't test a merge without running it (before Git 2.38).
   */
  conflicts: conflictsSchema,
});
export type TaskChanges = z.infer<typeof taskChangesSchema>;

/** Full commit ids only, so a comparison can't contain other Git revision syntax. */
const commitIdSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

/**
 * What `tasks.diff` shows. `changes`: work that is not on `branch` yet, saved or not; without
 * `branch`, the same changes `tasks.changes` counts. `uncommitted`: changes since the last commit.
 * `staged` and `unstaged`: the two parts of those, with untracked files in `unstaged`.
 * `turn`: the latest turn that changed files, for a task with a worktree. `commit`: one commit.
 * `commits`: only the listed commits, in any order. Each unbroken run of them is one net diff. A
 * file changed by several runs has their patches in one `patch`, oldest first, each after a line
 * such as `Commit 1a2b3c4d` or `Commits 1a2b3c4d to 5e6f7a8b`.
 * `branches`: what the `compare` branch has committed since it split from `base`, like
 * `git diff base...compare`. It needs only the repository, not a task's worktree or pending work.
 * `tasks.diffOptions` lists the branches, turn, and commits a task can use.
 */
export const diffComparisonSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("changes"), branch: z.exactOptional(z.string().min(1)) }),
  z.object({ kind: z.literal("uncommitted") }),
  z.object({ kind: z.literal("staged") }),
  z.object({ kind: z.literal("unstaged") }),
  z.object({ kind: z.literal("turn") }),
  z.object({ kind: z.literal("commit"), commit: commitIdSchema }),
  z.object({ kind: z.literal("commits"), commits: z.array(commitIdSchema).min(1).max(200) }),
  z.object({ kind: z.literal("branches"), base: z.string().min(1), compare: z.string().min(1) }),
]);
export type DiffComparison = z.infer<typeof diffComparisonSchema>;

const diffFileSchema = z.object({
  path: z.string().min(1),
  previousPath: z.string().min(1).nullable(),
  patch: z.string().nullable(),
});

/** A bounded, read-only preview of one comparison. */
export const taskDiffSchema = z.object({
  taskId: uuidV7Schema,
  /**
   * The branch compared with for `changes`, or the base for `branches`; otherwise the same branch
   * as `tasks.changes`.
   */
  branch: z.string().min(1).nullable(),
  files: z.array(diffFileSchema),
  truncated: z.boolean(),
});
export type TaskDiff = z.infer<typeof taskDiffSchema>;

/**
 * One file from `tasks.diff` whose patch includes every unchanged line, so it holds both versions
 * of the file in full. `file` is null once the file no longer differs; `patch` is null when it is
 * too large.
 */
export const taskDiffFileSchema = z.object({
  taskId: uuidV7Schema,
  file: diffFileSchema.nullable(),
});
export type TaskDiffFile = z.infer<typeof taskDiffFileSchema>;

const diffCommitSchema = z.object({
  commit: commitIdSchema,
  message: z.string(),
  committedAt: z.number().int().nonnegative(),
});

/** The comparisons `tasks.diff` accepts for a task now. */
export const taskDiffOptionsSchema = z.object({
  taskId: uuidV7Schema,
  /**
   * The task's own branch, or the one checked out in the project folder it uses. Null when there
   * is none, such as before its worktree exists or after it merges. Then only `branches` has
   * anything to show.
   */
  branch: z.string().min(1).nullable(),
  /** What `changes` compares with by default; the same branch as `tasks.changes`. */
  targetBranch: z.string().min(1).nullable(),
  /** Local and remote-tracking branches, newest commit first, without Bottleneck's task branches. */
  branches: z.array(z.string().min(1)),
  latestTurn: z.boolean(),
  /**
   * Newest first, up to 100. With a worktree, the task's commits that are not on its target.
   * Otherwise, the latest commits in the project folder, which tasks share.
   */
  commits: z.array(diffCommitSchema),
});
export type TaskDiffOptions = z.infer<typeof taskDiffOptionsSchema>;

/**
 * The same preview for a project's folder, without a task. `turn` is rejected, because only tasks
 * have turns, and `changes` without a branch is the same as `uncommitted`.
 */
export const projectDiffSchema = taskDiffSchema
  .omit({ taskId: true })
  .extend({ projectId: uuidV7Schema });
export type ProjectDiff = z.infer<typeof projectDiffSchema>;

/** One file from `projects.diff`, like `tasks.diffFile`. */
export const projectDiffFileSchema = taskDiffFileSchema
  .omit({ taskId: true })
  .extend({ projectId: uuidV7Schema });
export type ProjectDiffFile = z.infer<typeof projectDiffFileSchema>;

/**
 * The Git checkouts among a project's folders on this device, the project folder's first. Folders
 * outside Git, and ones in a checkout already listed, are left out.
 */
export const projectDirectoriesSchema = z.object({
  projectId: uuidV7Schema,
  directories: z.array(
    z.object({
      /**
       * What to send as `directory`, or null for the project folder. Extra directories with the
       * same folder name include parent folders, such as `work/api`.
       */
      directory: directorySchema.nullable(),
      /** The folder name to show. */
      name: z.string().min(1),
    }),
  ),
});
export type ProjectDirectories = z.infer<typeof projectDirectoriesSchema>;

/** What `projects.diff` can compare in a project's folder now. */
export const projectDiffOptionsSchema = z.object({
  projectId: uuidV7Schema,
  /**
   * The branch checked out in the folder. Null outside Git or with a detached HEAD, where
   * `branches` can still be compared with each other.
   */
  branch: z.string().min(1).nullable(),
  /** Local and remote-tracking branches, newest commit first, without Bottleneck's task branches. */
  branches: z.array(z.string().min(1)),
  /** The folder's latest commits, newest first, up to 100. */
  commits: z.array(diffCommitSchema),
});
export type ProjectDiffOptions = z.infer<typeof projectDiffOptionsSchema>;

/** Local branches a task can use, newest commit first, without Bottleneck's own task branches. */
export const taskBranchesSchema = z.object({
  taskId: uuidV7Schema,
  branches: z.array(z.string().min(1)),
});
export type TaskBranches = z.infer<typeof taskBranchesSchema>;

/**
 * What `tasks.setBranch` would find if it gave a worktree task `branch` as its target now. When
 * the task's branch has commits from its current target that `branch` lacks, only the task's own
 * changes move, and `conflicts` lists the files that replaying them there would conflict in.
 * Empty when they move cleanly or nothing has to move, as for a task without a worktree. Null
 * when Git can't test it, such as before version 2.38.
 */
export const taskBranchConflictsSchema = z.object({
  taskId: uuidV7Schema,
  branch: z.string().min(1),
  conflicts: z.array(z.string().min(1)).nullable(),
});
export type TaskBranchConflicts = z.infer<typeof taskBranchConflictsSchema>;
