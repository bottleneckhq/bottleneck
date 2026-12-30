import type {
  DiffComparison,
  ProjectDiff,
  ProjectDiffFile,
  ProjectDiffOptions,
  TaskDiff,
  TaskDiffFile,
  TaskDiffOptions,
} from "#api";

import { ApiError } from "../ipc/router.js";
import {
  afterMerges,
  changedPaths,
  checkedOutBranch,
  commitBase,
  commitViews,
  comparableBranches,
  comparableCommit,
  diffFile,
  diffPatches,
  historyContainsAll,
  historyContainsCommit,
  isAncestor,
  mergeBase,
  recentCommits,
  staged,
  uncommittedBase,
  worktreeBase,
  type DiffView,
} from "./git.js";
import { type ChangeSource, type FoundChanges, type Workspaces } from "./workspaces.js";
import { taskBranchPrefix } from "../../shared/worktrees.js";

/** The two states to compare, or null when there is nothing to show. */
type View = Promise<DiffView | null>;

const branchesIn = async (folder: string) =>
  (await comparableBranches(folder)).filter((name) => !name.startsWith(taskBranchPrefix));

/** Everything since a commit: up to the files on disk, or the branch when they are gone. */
const since = ({ folder, checkedOut, tip, ignored }: ChangeSource, from: string): DiffView => ({
  folder,
  from,
  to: checkedOut ? null : tip,
  ignored,
});

async function uncommitted(source: ChangeSource): View {
  // Without its folder, a worktree has only what was committed.
  return source.checkedOut ? since(source, await uncommittedBase(source.folder)) : null;
}

/** The part of the uncommitted changes that the next commit would include. */
async function stagedOnly({ folder, checkedOut }: ChangeSource): View {
  return checkedOut
    ? { folder, from: await uncommittedBase(folder), to: staged, ignored: [] }
    : null;
}

/** The part of the uncommitted changes that is not staged, including untracked files. */
const unstagedOnly = ({ folder, checkedOut, ignored }: ChangeSource): DiffView | null =>
  checkedOut ? { folder, from: null, to: null, ignored } : null;

/** What the task would add to its target, or a project folder's uncommitted changes. */
async function pending(source: ChangeSource): View {
  const { folder, checkedOut, branch, target, tip } = source;
  if (target === null) return uncommitted(source);
  if (checkedOut) return since(source, await worktreeBase(folder, target));
  const base = await mergeBase(folder, target, tip);
  if (!base) throw new ApiError("invalid_input", `${branch} shares no history with its target.`);
  return since(source, base);
}

/** The newest commit of a branch the pickers offer. */
async function branchTip(folder: string, name: string): Promise<string> {
  // Checking the list keeps other Git revision syntax out.
  const commit = (await branchesIn(folder)).includes(name)
    ? await comparableCommit(folder, name)
    : null;
  if (!commit) throw new ApiError("invalid_input", `There is no branch named ${name}.`);
  return commit;
}

async function comparedWith(source: ChangeSource, name: string): View {
  const { folder, tip } = source;
  const commit = await branchTip(folder, name);
  const base = await mergeBase(folder, commit, tip);
  if (!base) throw new ApiError("invalid_input", `${name} shares no history with these changes.`);
  return since(source, base);
}

type BranchComparison = Extract<DiffComparison, { kind: "branches" }>;

/** What one branch has committed since it split from another. Reads no files on disk. */
async function betweenBranches(
  folder: string | null,
  { base, compare }: BranchComparison,
): Promise<{ branch: string; views: DiffView[] }> {
  if (!folder)
    throw new ApiError("invalid_input", "There is no Git repository here to compare branches in.");
  const [from, to] = await Promise.all([branchTip(folder, base), branchTip(folder, compare)]);
  const split = await mergeBase(folder, from, to);
  if (!split) throw new ApiError("invalid_input", `${compare} shares no history with ${base}.`);
  return { branch: base, views: [{ folder, from: split, to, ignored: [] }] };
}

async function latestTurn(source: ChangeSource): View {
  const { folder, checkedOut, turns } = source;
  if (!turns)
    throw new ApiError("invalid_input", "Only tasks with a worktree record each turn's changes.");
  const { start, saved, active } = turns;
  const [last, previous = start] = saved;
  // Merging the target before a turn is not part of that turn.
  if (checkedOut && active) return since(source, await afterMerges(folder, last ?? start, "HEAD"));
  if (!last) return null;
  return {
    folder,
    from: await afterMerges(folder, previous, `${last}^`),
    to: last,
    ignored: [],
  };
}

async function oneCommit({ folder, tip }: ChangeSource, commit: string): View {
  if (!(await isAncestor(folder, commit, tip)))
    throw new ApiError("invalid_input", "This commit is no longer on the branch.");
  return { folder, from: await commitBase(folder, commit), to: commit, ignored: [] };
}

async function severalCommits(folder: string, commits: readonly string[], tips?: string[]) {
  const views = (await historyContainsAll(folder, commits, tips))
    ? await commitViews(folder, commits)
    : null;
  if (!views)
    throw new ApiError(
      "invalid_input",
      `One of these commits is no longer ${tips ? "on the branch" : "in the project's Git history"}.`,
    );
  return views;
}

const only = (view: DiffView | null) => (view ? [view] : []);

/** The branch and states a comparison means right now. There are none with nothing to show. */
async function resolve(
  { branch, source }: FoundChanges,
  compare: Exclude<DiffComparison, BranchComparison>,
): Promise<{ branch: string | null; views: DiffView[] }> {
  if (!source) return { branch, views: [] };
  switch (compare.kind) {
    case "changes": {
      const other = compare.branch;
      return other === undefined || other === branch
        ? { branch, views: only(await pending(source)) }
        : { branch: other, views: only(await comparedWith(source, other)) };
    }
    case "uncommitted":
      return { branch, views: only(await uncommitted(source)) };
    case "staged":
      return { branch, views: only(await stagedOnly(source)) };
    case "unstaged":
      return { branch, views: only(unstagedOnly(source)) };
    case "turn":
      return { branch, views: only(await latestTurn(source)) };
    case "commit":
      return { branch, views: only(await oneCommit(source, compare.commit)) };
    case "commits":
      return {
        branch,
        views: await severalCommits(source.folder, compare.commits, [source.tip]),
      };
  }
}

/** The branches and commits that can be compared. Branches need only a repository. */
async function choices(
  { source }: FoundChanges,
  repository: string | null,
  withoutTaskBranches: Workspaces["withoutTaskBranches"],
) {
  const branches = repository ? withoutTaskBranches(await branchesIn(repository)) : [];
  if (!source) return { branch: null, branches, commits: [] };
  const { folder, branch, tip, target } = source;
  return { branch, branches, commits: await recentCommits(folder, tip, target) };
}

/**
 * The files a task has changed, for an agent taking it over. Without a worktree, these are the
 * project folder's uncommitted changes. Paths in an extra directory start with its name.
 */
export async function taskChangedPaths(
  { changeSource, directories }: Pick<Workspaces, "changeSource" | "directories">,
  taskId: string,
): Promise<string[]> {
  const found = await Promise.all(
    [undefined, ...directories(taskId)].map(async (directory) => {
      const { views } = await resolve(await changeSource(taskId, { directory }), {
        kind: "changes",
      });
      const paths = (await Promise.all(views.map(changedPaths))).flat();
      return directory === undefined ? paths : paths.map((path) => `${directory}/${path}`);
    }),
  );
  return found.flat();
}

/**
 * Serves the `tasks.diff*` and `projects.diff*` operations to any mod that declares them. Mods
 * can't run Git, so this reads it for them. It never changes a repository.
 */
export function createTaskDiffs({
  changeSource,
  projectSource,
  projectFolder,
  taskRepository,
  projectRepository,
  withoutTaskBranches,
}: Pick<
  Workspaces,
  | "withoutTaskBranches"
  | "changeSource"
  | "projectSource"
  | "projectFolder"
  | "taskRepository"
  | "projectRepository"
>) {
  async function taskComparison(taskId: string, compare: DiffComparison, directory?: string) {
    return compare.kind === "branches"
      ? betweenBranches(await taskRepository(taskId, directory), compare)
      : resolve(await changeSource(taskId, { directory }), compare);
  }

  async function projectComparison(projectId: string, compare: DiffComparison, directory?: string) {
    if (compare.kind === "branches")
      return betweenBranches(await projectRepository(projectId, directory), compare);
    if (compare.kind !== "commit" && compare.kind !== "commits")
      return resolve(await projectSource(projectId, directory), compare);
    const folder = projectFolder(projectId, directory);
    if (compare.kind === "commits") {
      const views = await severalCommits(folder, compare.commits);
      return { branch: await checkedOutBranch(folder), views };
    }
    const { commit } = compare;
    if (!(await historyContainsCommit(folder, commit)))
      throw new ApiError("invalid_input", "This commit is no longer in the project's Git history.");
    return {
      branch: await checkedOutBranch(folder),
      views: [{ folder, from: await commitBase(folder, commit), to: commit, ignored: [] }],
    };
  }

  return {
    async diff(
      taskId: string,
      compare: DiffComparison = { kind: "changes" },
      directory?: string,
    ): Promise<TaskDiff> {
      const { branch, views } = await taskComparison(taskId, compare, directory);
      return { taskId, branch, ...(await diffPatches(views)) };
    },

    async file(
      taskId: string,
      path: string,
      compare: DiffComparison = { kind: "changes" },
      directory?: string,
    ): Promise<TaskDiffFile> {
      const { views } = await taskComparison(taskId, compare, directory);
      return { taskId, file: await diffFile(views, path) };
    },

    async options(taskId: string, directory?: string): Promise<TaskDiffOptions> {
      const found = await changeSource(taskId, { directory });
      const turns = found.source?.turns;
      return {
        taskId,
        targetBranch: found.branch,
        latestTurn: !!turns && (turns.active || turns.saved.length > 0),
        ...(await choices(found, await taskRepository(taskId, directory), withoutTaskBranches)),
      };
    },

    async projectDiff(
      projectId: string,
      compare: DiffComparison = { kind: "uncommitted" },
      directory?: string,
    ): Promise<ProjectDiff> {
      const { branch, views } = await projectComparison(projectId, compare, directory);
      return { projectId, branch, ...(await diffPatches(views)) };
    },

    async projectFile(
      projectId: string,
      path: string,
      compare: DiffComparison = { kind: "uncommitted" },
      directory?: string,
    ): Promise<ProjectDiffFile> {
      const { views } = await projectComparison(projectId, compare, directory);
      return { projectId, file: await diffFile(views, path) };
    },

    async projectOptions(projectId: string, directory?: string): Promise<ProjectDiffOptions> {
      const found = await projectSource(projectId, directory);
      return {
        projectId,
        ...(await choices(
          found,
          await projectRepository(projectId, directory),
          withoutTaskBranches,
        )),
      };
    },
  };
}
