import { expect, test } from "vitest";

import {
  availableKinds,
  emptyMessage,
  keepComparison,
  pinnedCommits,
  savedChoice,
  startComparison,
  type DiffOptions,
} from "./compare";

const commit = (id: string) => ({ commit: id.repeat(40), message: id, committedAt: 1 });
const options: DiffOptions = {
  branch: "bottleneck/task",
  targetBranch: "main",
  branches: ["main", "origin/main"],
  latestTurn: true,
  commits: [commit("b"), commit("a")],
};
const bare = { ...options, latestTurn: false, commits: [] };

test("offers only comparisons the task has", () => {
  expect(availableKinds(options)).toEqual([
    "changes",
    "uncommitted",
    "staged",
    "unstaged",
    "turn",
    "commit",
    "branches",
  ]);
  expect(availableKinds({ ...bare, branches: [] })).toEqual([
    "changes",
    "uncommitted",
    "staged",
    "unstaged",
  ]);
});

test("starts Commits on the newest commit", () => {
  expect(startComparison("commit", options)).toEqual({ kind: "commit", commit: "b".repeat(40) });
  expect(startComparison("commit", bare)).toEqual({ kind: "changes" });
});

test("starts Branches with the work's branch against the main one", () => {
  const start = (next: Partial<DiffOptions>) =>
    startComparison("branches", { ...options, ...next });
  const merged = { branch: null, targetBranch: "feature" };
  expect(start({ ...merged, branches: ["feature", "master", "origin/master"] })).toEqual({
    kind: "branches",
    base: "origin/master",
    compare: "feature",
  });
  expect(start({})).toEqual({ kind: "branches", base: "origin/main", compare: "main" });
  expect(start({ ...merged, branches: ["one", "two"] })).toEqual({
    kind: "branches",
    base: "two",
    compare: "one",
  });
  expect(start({ branches: ["main"] })).toEqual({
    kind: "branches",
    base: "main",
    compare: "main",
  });
  expect(start({ branches: [] })).toEqual({ kind: "changes" });
});

test("an empty branch comparison says which direction is empty", () => {
  const compare = { kind: "branches", base: "develop", compare: "public/main" } as const;
  expect(emptyMessage(compare)).toBe(
    "public/main has no changes to add to develop. Swap the branches to see what develop would add to public/main.",
  );
  expect(emptyMessage({ ...compare, compare: "develop" })).toContain("the same branch");
  expect(emptyMessage({ kind: "changes" })).toBe("No pending changes.");
});

test("a branch comparison replaces only the branches that are gone", () => {
  const compare = { kind: "branches", base: "release", compare: "feature" } as const;
  const keep = (branches: string[]) => keepComparison(compare, { ...options, branches });
  expect(keep(["main", "release", "feature"])).toBe(compare);
  expect(keep(["main", "feature"])).toEqual({ ...compare, base: "main" });
  expect(keep(["main", "release"])).toEqual({ ...compare, compare: "main" });
  expect(keep(["release", "main"])).toEqual({ ...compare, compare: "main" });
  expect(keep([])).toEqual({ kind: "changes" });
});

test("a refresh keeps the comparison until what it names is gone", () => {
  const older = { kind: "commit", commit: "a".repeat(40) } as const;
  expect(keepComparison(older, options)).toBe(older);
  expect(keepComparison(older, { ...options, commits: [commit("b")] })).toEqual({
    kind: "commit",
    commit: "b".repeat(40),
  });
  expect(keepComparison(older, bare)).toEqual({ kind: "changes" });
  expect(keepComparison({ kind: "turn" }, bare)).toEqual({ kind: "changes" });
  const remote = { kind: "changes", branch: "origin/main" } as const;
  expect(keepComparison(remote, options)).toBe(remote);
  expect(keepComparison(remote, { ...options, branches: ["main"] })).toEqual({ kind: "changes" });
  // A merged worktree has no changes left to compare with another branch.
  expect(keepComparison(remote, { ...options, branch: null })).toEqual({ kind: "changes" });
});

test("reads one or several commits from pane data and ignores anything else", () => {
  const projectId = "project";
  expect(pinnedCommits({ kind: "commit", projectId, commit: "a" })).toEqual({
    projectId,
    directory: null,
    compare: { kind: "commit", commit: "a" },
  });
  expect(
    pinnedCommits({ kind: "commits", projectId, directory: "api", commits: ["a", "b"] }),
  ).toEqual({
    projectId,
    directory: "api",
    compare: { kind: "commits", commits: ["a", "b"] },
  });
  for (const data of [null, [], { kind: "commits", projectId, commits: [] }])
    expect(pinnedCommits(data)).toBeNull();
  expect(pinnedCommits({ kind: "commits", projectId, commits: ["a", 1] })).toBeNull();
  expect(pinnedCommits({ kind: "commit", commit: "a" })).toBeNull();
});

test("reads the project and comparison saved with the pane", () => {
  const saved = { kind: "project", projectId: "project" };
  for (const compare of [
    { kind: "staged" },
    { kind: "changes" },
    { kind: "changes", branch: "main" },
    { kind: "commit", commit: "a" },
    { kind: "branches", base: "main", compare: "feature" },
  ])
    expect(savedChoice({ ...saved, compare })).toEqual({ projectId: "project", compare });
  for (const compare of [
    null,
    { kind: "commit" },
    { kind: "branches", base: "a" },
    { kind: "other" },
  ])
    expect(savedChoice({ ...saved, compare })).toEqual({ projectId: "project", compare: null });
  expect(savedChoice(saved)).toEqual({ projectId: "project", compare: null });
  expect(savedChoice({ kind: "commit", projectId: "project", commit: "a" })).toBeNull();
  expect(savedChoice(null)).toBeNull();
  expect(pinnedCommits(saved)).toBeNull();
});
