import { expect, test } from "vitest";

import {
  availableKinds,
  keepComparison,
  pinnedCommits,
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
  ]);
  expect(availableKinds(bare)).toEqual(["changes", "uncommitted", "staged", "unstaged"]);
});

test("starts Commits on the newest commit", () => {
  expect(startComparison("commit", options)).toEqual({ kind: "commit", commit: "b".repeat(40) });
  expect(startComparison("commit", bare)).toEqual({ kind: "changes" });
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
});

test("reads one or several commits from pane data and ignores anything else", () => {
  const projectId = "project";
  expect(pinnedCommits({ kind: "commit", projectId, commit: "a" })).toEqual({
    projectId,
    compare: { kind: "commit", commit: "a" },
  });
  expect(pinnedCommits({ kind: "commits", projectId, commits: ["a", "b"] })).toEqual({
    projectId,
    compare: { kind: "commits", commits: ["a", "b"] },
  });
  for (const data of [null, [], { kind: "commits", projectId, commits: [] }])
    expect(pinnedCommits(data)).toBeNull();
  expect(pinnedCommits({ kind: "commits", projectId, commits: ["a", 1] })).toBeNull();
  expect(pinnedCommits({ kind: "commit", commit: "a" })).toBeNull();
});
