import { expect, test } from "vitest";

import { layoutGraph } from "./graph";
import type { Commit } from "./history";

function commit(id: string, ...parents: string[]): Commit {
  return { id, parents, author: "", date: new Date(0), refs: [], subject: id };
}

test("draws a merge into two lanes and joins both branches at their common ancestor", () => {
  const { width, rows } = layoutGraph(
    [
      commit("merge", "main", "feature"),
      commit("feature", "root"),
      commit("main", "root"),
      commit("root"),
    ],
    false,
  );
  expect(width).toBe(2);
  expect(rows.map((row) => row.lane)).toEqual([0, 1, 0, 1]);
  expect(rows.map((row) => row.parents.map(({ from, to }) => [from, to]))).toEqual([
    [
      [0, 0],
      [0, 1],
    ],
    [[1, 1]],
    [[0, 1]],
    [],
  ]);
  expect(rows[1]?.through).toEqual([{ from: 0, to: 0, color: rows[0]?.color }]);
});

test("continues a parent lane beyond a page boundary and stops at the end of history", () => {
  const commits = [commit("tip", "parent")];
  expect(layoutGraph(commits, true).rows[0]?.parents).toHaveLength(1);
  expect(layoutGraph(commits, false).rows[0]?.parents).toEqual([]);
});
