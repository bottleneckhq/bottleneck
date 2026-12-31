import type { Run, Task } from "#schema";
import { expect, test } from "vitest";

import { inboxIdsForTask, inboxItems, isInboxItemRead, readInboxIds } from "./inbox-items";

const task = { id: "task", status: "pending_approval", updatedAt: 100 } as Task;
const run = {
  id: "first",
  taskId: task.id,
  status: "exited",
  exitReason: "error",
  timing: { finishedAt: 12 },
} as Run;
const completed = {
  ...run,
  id: "second",
  origin: "external",
  exitReason: "completed",
  timing: { startedAt: 15, finishedAt: 20 },
} as const;

test("a cold start includes missed attempts once and keeps review read after moving the task", () => {
  const runs = [run, completed];
  const items = inboxItems([task], runs, new Map());
  expect(items).toMatchObject([
    { id: "second", active: true, label: "Ready for review", time: 20 },
    { id: "first", active: false, label: "Run failed", time: 12 },
  ]);
  const read = readInboxIds(JSON.parse(JSON.stringify([items[0]!.id])));
  const history = inboxItems([{ ...task, status: "done" }], runs, new Map());
  expect(history.filter((item) => !read.has(item.id))).toMatchObject([{ id: "first" }]);
  expect(history[0]).toMatchObject({ active: false, label: "Completed" });
});

test("a new approval on the same run is unread and resolved requests disappear", () => {
  const waiting = { ...task, status: "needs_input", needsInputReason: "permission" } as const;
  const live = { ...run, status: "needs_input", exitReason: null, updatedAt: 10 } as const;
  const items = inboxItems([waiting], [live], new Map());
  expect(items).toMatchObject([{ active: true, label: "Permission" }]);
  const next = inboxItems([waiting], [{ ...live, updatedAt: 11 }], new Map());
  expect(next[0]!.id).not.toBe(items[0]!.id);
  expect(
    inboxItems([{ ...task, status: "working" }], [{ ...live, status: "running" }], new Map()),
  ).toEqual([]);
});

test("a failed retry without a run stays distinct from a previous error", () => {
  const waiting = { ...task, status: "needs_input" } as const;
  const previews = new Map([
    [task.id, { text: "Setup failed", startFailure: { id: "event", time: 30 } }],
  ]);
  expect(inboxItems([waiting], [run], previews)).toMatchObject([
    { id: "event", label: "Failed to start", active: true },
    { id: "first", active: false },
  ]);
});

test("opening a task clears its current items and leaves later results and other tasks unread", () => {
  const other = { ...task, id: "other" };
  const otherRun = { ...completed, id: "other-run", taskId: other.id };
  const previews = new Map();
  const items = inboxItems([task, other], [run, completed, otherRun], previews);
  const read = new Set(inboxIdsForTask(task, items, previews));
  const nextRun = { ...completed, id: "third", timing: { startedAt: 25, finishedAt: 30 } };
  const next = inboxItems([task, other], [run, completed, otherRun, nextRun], previews);
  expect([...read]).toEqual(["second", "first"]);
  expect(next.filter((item) => !isInboxItemRead(item, read)).map(({ id }) => id)).toEqual([
    "third",
    "other-run",
  ]);
});

test("opening a task before its start failure preview loads still clears that failure", () => {
  const waiting = { ...task, status: "needs_input" } as const;
  const items = inboxItems([waiting], [run], new Map());
  const read = new Set(inboxIdsForTask(waiting, items, new Map()));
  const preview = { text: "Setup failed", startFailure: { id: "event", time: 100 } };
  const loaded = inboxItems([waiting], [run], new Map([[waiting.id, preview]]));
  expect(loaded.every((item) => isInboxItemRead(item, read))).toBe(true);

  const retried = { ...waiting, updatedAt: 200 };
  const nextPreview = { ...preview, startFailure: { id: "next-event", time: 200 } };
  const next = inboxItems([retried], [run], new Map([[retried.id, nextPreview]]));
  expect(next.filter((item) => !isInboxItemRead(item, read))).toMatchObject([{ id: "next-event" }]);
});

test("cancellations and unavailable tasks do not enter history", () => {
  expect(
    inboxItems(
      [{ ...task, status: "draft" }],
      [
        { ...run, exitReason: "cancelled" },
        { ...completed, taskId: "gone" },
      ],
      new Map(),
    ),
  ).toEqual([]);
  expect(readInboxIds({})).toEqual(new Set());
  expect(readInboxIds(["a", 42, null, "a"])).toEqual(new Set(["a"]));
});
