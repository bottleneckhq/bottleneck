import {
  BOARD_COLUMN_IDS as ids,
  uuidv7,
  type BoardColumn,
  type Task,
  type TaskStatus,
} from "#schema";
import { expect, test } from "vitest";

import { presetLayout, standardLayout } from "../../../shared/board-layout";
import { chooseMainButton, updateColumn } from "./board-draft";
import { taskButtons } from "./task-buttons";

const idle = { canFinish: true, canMerge: false, answering: false };
const labels = (
  layout: typeof standardLayout,
  task: TaskStatus | Pick<Task, "status" | "placement">,
  state: Partial<typeof idle> = {},
) =>
  taskButtons(layout, typeof task === "string" ? { status: task } : task, {
    ...idle,
    ...state,
  }).map(({ label }) => label);

test("shows the buttons chosen for the task's column", () => {
  expect(labels(standardLayout, "draft")).toEqual(["Queue"]);
  expect(labels(standardLayout, "needs_input")).toEqual(["Retry"]);
  expect(labels(standardLayout, "pending_approval")).toEqual(["Done"]);
  expect(labels(standardLayout, "pending_approval", { canMerge: true })).toEqual(["Merge", "Done"]);
  expect(labels(standardLayout, "working")).toEqual([]);
  const layout = updateColumn(standardLayout, ids.review, {
    buttons: [
      { label: "Ship", action: "merge", to: ids.done },
      { label: "Try again", action: "run", to: ids.queued },
      { label: null, action: "none", to: ids.needsInput },
    ],
  });
  expect(labels(layout, "pending_approval", { canMerge: true })).toEqual([
    "Ship",
    "Try again",
    "Needs input",
  ]);
});

test("the main button is the chosen one, or the first, even while it can't act", () => {
  const mains = (buttons: BoardColumn["buttons"], state: Partial<typeof idle> = {}) =>
    taskButtons(
      updateColumn(standardLayout, ids.review, { buttons }),
      { status: "pending_approval" },
      { ...idle, ...state },
    ).map(({ main }) => main);
  const buttons: BoardColumn["buttons"] = [
    { label: null, action: "finish", to: ids.done },
    { label: null, action: "run", to: ids.queued },
    { label: null, action: "none", to: ids.needsInput },
  ];
  expect(mains(buttons)).toEqual([true, false, false]);
  const chosen = chooseMainButton(buttons, 1);
  expect(mains(chosen)).toEqual([false, true, false]);
  expect(mains(chosen, { answering: true })).toEqual([false, false]);
  // Going back to the first leaves nothing to save.
  expect(chooseMainButton(chosen, 0)).toEqual(buttons);
});

test("Done is the main button once there is nothing left to merge", () => {
  const mains = (canMerge: boolean, canFinish = true) =>
    taskButtons(standardLayout, { status: "pending_approval" }, { ...idle, canMerge, canFinish })
      .filter(({ main }) => main)
      .map(({ label }) => label);
  expect(mains(true)).toEqual(["Merge"]);
  expect(mains(false)).toEqual(["Done"]);
  expect(mains(false, false)).toEqual([]);
});

test("leaves out buttons that can't act on the task now", () => {
  // A permission request holds a live run, so the task can't finish yet.
  expect(labels(standardLayout, "pending_approval", { canFinish: false })).toEqual([]);
  // Answering the agent continues its run, so there is nothing to retry.
  expect(labels(standardLayout, "needs_input", { answering: true })).toEqual([]);
  const id = uuidv7();
  const working = { status: "working", placement: { columnId: id, status: "working" } } as const;
  const layout = updateColumn(
    presetLayout("agentReview", () => id),
    id,
    {
      buttons: [
        { label: "Skip", action: "none", to: ids.review },
        { label: null, action: "run", to: ids.queued },
        { label: null, action: "finish", to: ids.done },
        { label: "Stop", action: "stop", to: ids.drafts },
      ],
    },
  );
  expect(labels(layout, working, { canFinish: false })).toEqual(["Skip", "Stop"]);
});

test("a finished task's button names the column it moves to", () => {
  const released = uuidv7();
  const layout = {
    ...standardLayout,
    columns: [
      ...updateColumn(standardLayout, ids.done, {
        buttons: [{ label: null, action: "finish", to: released }],
      }).columns,
      { ...standardLayout.columns.at(-1)!, id: released, name: "Released" },
    ],
  };
  expect(labels(layout, "done", { canFinish: false })).toEqual(["Released"]);
});
