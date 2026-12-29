import { expect, it } from "vitest";

import { openTask, viewBefore } from "./task-workspaces";

it("goes back through the tasks and page a task was opened from", () => {
  const [a, b] = openTask(openTask([], "a", "tab"), "b", "workspace:a");
  const open = ["board", "tab", "workspace:a", "workspace:b"];
  expect(viewBefore(b!, open)).toBe("workspace:a");
  expect(viewBefore(a!, open)).toBe("tab");
});

it("skips views that have closed, down to the board", () => {
  const b = openTask(openTask([], "a", "tab"), "b", "workspace:a")[1]!;
  expect(viewBefore(b, ["board", "tab", "workspace:b"])).toBe("tab");
  expect(viewBefore(b, ["board", "workspace:b"])).toBe("board");
});

it("doesn't loop between two tasks that link to each other", () => {
  const both = openTask(openTask([], "a", "board"), "b", "workspace:a");
  expect(openTask(both, "a", "workspace:b")).toEqual(both);
});

it("returns to the latest page when a hidden workspace is opened again", () => {
  const [a] = openTask(openTask([], "a", "board"), "a", "tab");
  expect(a?.trail).toEqual(["tab"]);
});
