import type { Run, Task } from "#schema";
import { expect, it } from "vitest";

import { createAgentWatch } from "./agent-watch";

const task = (status: Task["status"], title = "Fix login") =>
  ({ id: "task", title, status, needsInputReason: null }) as Task;
const run = (exitReason: Run["exitReason"]) =>
  ({ taskId: "task", status: exitReason ? "exited" : "running", exitReason }) as Run;

function watching(status: Task["status"]) {
  const watch = createAgentWatch();
  watch.refreshed([task(status)], []);
  return watch;
}

it("reports a finished agent once, and nothing on the first load", () => {
  const watch = createAgentWatch();
  expect(watch.refreshed([task("pending_approval")], [])).toEqual([]);
  expect(watch.refreshed([task("working")], [])).toEqual([]);
  const finished = [task("pending_approval")];
  expect(watch.refreshed(finished, [])).toMatchObject([{ action: "ready for review" }]);
  expect(watch.refreshed(finished, [])).toEqual([]);
});

it("still reports an agent that finished just before the user saved something else", () => {
  const watch = watching("working");
  const renamed = task("pending_approval", "Fix sign-in");
  watch.saved(renamed, false);
  expect(watch.refreshed([renamed], [])).toMatchObject([{ task: { title: "Fix sign-in" } }]);
});

it("doesn't report the user's own moves", () => {
  const watch = watching("working");
  const moved = task("pending_approval");
  watch.saved(moved, true);
  expect(watch.refreshed([moved], [])).toEqual([]);
});

it("reports a new or requeued task whose agent stops before the next refresh", () => {
  const created = createAgentWatch();
  created.refreshed([], []);
  created.saved(task("queued"), false);
  expect(created.refreshed([task("needs_input")], [])).toHaveLength(1);

  const requeued = watching("needs_input");
  requeued.saved(task("queued"), true);
  expect(requeued.refreshed([task("needs_input")], [run("crashed")])).toHaveLength(1);
});

it("uses each task's latest run", () => {
  const watch = watching("working");
  expect(watch.refreshed([task("needs_input")], [run("crashed"), run("error")])).toHaveLength(1);
});
