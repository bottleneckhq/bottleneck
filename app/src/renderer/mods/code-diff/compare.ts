import type { DiffComparison, TaskDiffOptions } from "#api";

import type { ModClient } from "../sdk/index";

type PaneData = Parameters<Parameters<ModClient["onPaneData"]>[0]>[0];

/** What a task, or a project's folder without one, can compare. */
export type DiffOptions = Omit<TaskDiffOptions, "taskId">;

/** The comparisons in the menu. Several commits come only from another pane, as pane data. */
export type ComparisonKind = Exclude<DiffComparison["kind"], "commits">;

export const comparisonLabels: Record<ComparisonKind, string> = {
  changes: "Changes",
  uncommitted: "Uncommitted",
  staged: "Staged",
  unstaged: "Unstaged",
  turn: "Latest turn",
  commit: "Commits",
  branches: "Branches",
};

const emptyMessages: Record<Exclude<DiffComparison["kind"], "branches">, string> = {
  changes: "No pending changes.",
  uncommitted: "No uncommitted changes.",
  staged: "No staged changes.",
  unstaged: "No unstaged changes.",
  turn: "No changes in the latest turn.",
  commit: "This commit changes no files.",
  commits: "Together, these commits change no files.",
};

/** Says why nothing is listed. Between branches, the direction matters, so it names both. */
export function emptyMessage(comparison: DiffComparison): string {
  if (comparison.kind !== "branches") return emptyMessages[comparison.kind];
  const { base, compare } = comparison;
  return base === compare
    ? "Base and Compare are the same branch."
    : `${compare} has no changes to add to ${base}. Swap the branches to see what ${base} would add to ${compare}.`;
}

/** The project commits another pane asked to show, or null for this pane's own comparison. */
export function pinnedCommits(
  data: PaneData,
): { projectId: string; directory: string | null; compare: DiffComparison } | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { kind, projectId, commit, commits } = data;
  if (typeof projectId !== "string") return null;
  const directory = typeof data["directory"] === "string" ? data["directory"] : null;
  if (kind === "commit" && typeof commit === "string")
    return { projectId, directory, compare: { kind, commit } };
  if (kind === "commits" && Array.isArray(commits)) {
    const ids = commits.filter((id) => typeof id === "string");
    if (ids.length && ids.length === commits.length)
      return { projectId, directory, compare: { kind, commits: ids } };
  }
  return null;
}

/** The project and comparison this pane last showed without a task, or null. */
export function savedChoice(
  data: PaneData,
): { projectId: string; compare: DiffComparison | null } | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { kind, projectId, compare } = data;
  if (kind !== "project" || typeof projectId !== "string") return null;
  return { projectId, compare: readComparison(compare) };
}

function readComparison(value: PaneData | undefined): DiffComparison | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { kind, branch, commit, base, compare } = value;
  switch (kind) {
    case "changes":
      return typeof branch === "string" ? { kind, branch } : { kind };
    case "uncommitted":
    case "staged":
    case "unstaged":
      return { kind };
    case "commit":
      return typeof commit === "string" ? { kind, commit } : null;
    case "branches":
      return typeof base === "string" && typeof compare === "string"
        ? { kind, base, compare }
        : null;
    default:
      return null;
  }
}

/** The comparisons with something to show. */
export function availableKinds(options: DiffOptions): ComparisonKind[] {
  return [
    "changes",
    "uncommitted",
    "staged",
    "unstaged",
    ...(options.latestTurn ? (["turn"] as const) : []),
    ...(options.commits.length ? (["commit"] as const) : []),
    ...(options.branches.length ? (["branches"] as const) : []),
  ];
}

/** Usual names for a repository's main branch. The remote's is likely the more recent one. */
const mainBranches = ["origin/main", "origin/master", "main", "master"];

/**
 * Compares the branch the work is on or goes to with the main one, keeping either side of `now`
 * that still exists. Null without branches.
 */
function chooseBranches(
  { branch, targetBranch, branches }: DiffOptions,
  now?: { base: string; compare: string },
) {
  const listed = (name: string | null = null) =>
    name !== null && branches.includes(name) ? name : null;
  const base = listed(now?.base);
  const compare =
    listed(now?.compare) ??
    [targetBranch, branch, ...branches].find((name) => listed(name) && name !== base) ??
    base;
  if (!compare) return null;
  const others = branches.filter((name) => name !== compare);
  const main = mainBranches.find((name) => others.includes(name));
  return { kind: "branches", base: base ?? main ?? others[0] ?? compare, compare } as const;
}

/**
 * Starts a comparison: Changes against the default branch, the newest commit, or the work's
 * branch against the main one.
 */
export function startComparison(kind: ComparisonKind, options: DiffOptions): DiffComparison {
  if (kind === "branches") return chooseBranches(options) ?? { kind: "changes" };
  if (kind !== "commit") return { kind };
  const newest = options.commits[0];
  return newest ? { kind, commit: newest.commit } : { kind: "changes" };
}

/** Keeps the current comparison while it is still available, and otherwise starts again. */
export function keepComparison(compare: DiffComparison, options: DiffOptions): DiffComparison {
  if (compare.kind === "commit")
    return options.commits.some(({ commit }) => commit === compare.commit)
      ? compare
      : startComparison("commit", options);
  if (compare.kind === "turn") return options.latestTurn ? compare : { kind: "changes" };
  if (compare.kind === "changes" && compare.branch !== undefined)
    // Without a branch of its own, there are no changes to compare with another one.
    return options.branch !== null && options.branches.includes(compare.branch)
      ? compare
      : { kind: "changes" };
  if (compare.kind === "branches") {
    const next = chooseBranches(options, compare);
    if (next?.base === compare.base && next.compare === compare.compare) return compare;
    return next ?? { kind: "changes" };
  }
  return compare;
}
