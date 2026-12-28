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
};

export const emptyMessages: Record<DiffComparison["kind"], string> = {
  changes: "No pending changes.",
  uncommitted: "No uncommitted changes.",
  staged: "No staged changes.",
  unstaged: "No unstaged changes.",
  turn: "No changes in the latest turn.",
  commit: "This commit changes no files.",
  commits: "Together, these commits change no files.",
};

/** The project commits another pane asked to show, or null for this pane's own comparison. */
export function pinnedCommits(
  data: PaneData,
): { projectId: string; compare: DiffComparison } | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { kind, projectId, commit, commits } = data;
  if (typeof projectId !== "string") return null;
  if (kind === "commit" && typeof commit === "string")
    return { projectId, compare: { kind, commit } };
  if (kind === "commits" && Array.isArray(commits)) {
    const ids = commits.filter((id) => typeof id === "string");
    if (ids.length && ids.length === commits.length)
      return { projectId, compare: { kind, commits: ids } };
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
  const { kind, branch, commit } = value;
  switch (kind) {
    case "changes":
      return typeof branch === "string" ? { kind, branch } : { kind };
    case "uncommitted":
    case "staged":
    case "unstaged":
      return { kind };
    case "commit":
      return typeof commit === "string" ? { kind, commit } : null;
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
  ];
}

/** Starts a comparison: Changes against the default branch, or the newest commit. */
export function startComparison(kind: ComparisonKind, options: DiffOptions): DiffComparison {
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
    return options.branches.includes(compare.branch) ? compare : { kind: "changes" };
  return compare;
}
