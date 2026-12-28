import { expect, test } from "vitest";

import {
  blankPane,
  browserContent,
  closePane,
  dragRatio,
  dropEdge,
  modTaskId,
  movePane,
  openAdjacentMod,
  positionPanes,
  positionSplits,
  readLayout,
  resizeSplit,
  setPaneContent,
  setPaneData,
  showTask,
  splitPane,
} from "./layout";

const terminal = { kind: "mod", id: "bottleneck.terminal" } as const;
const task = { kind: "task", id: "01986d48-9f1f-702e-ad97-9dd80e951403" } as const;
const custom = { kind: "mod", id: "personal.custom" } as const;

test("restores a task list split beside Task Detail", () => {
  const detail = setPaneContent(blankPane("detail"), "detail", task);
  const layout = splitPane(detail, "detail", "row", "list", { kind: "task-list" });
  expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
});

test("lays out a terminal, task, and personal mod with stable pane IDs through edits", () => {
  let layout = setPaneContent(blankPane("left"), "left", terminal);
  layout = splitPane(layout, "left", "row", "upper-right");
  layout = setPaneContent(layout, "upper-right", task);
  layout = splitPane(layout, "upper-right", "column", "lower-right");
  layout = setPaneContent(layout, "lower-right", custom);

  expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  expect(positionPanes(layout)).toEqual([
    { paneId: "left", content: terminal, x: 0, y: 0, width: 50, height: 100 },
    { paneId: "upper-right", content: task, x: 50, y: 0, width: 50, height: 50 },
    { paneId: "lower-right", content: custom, x: 50, y: 50, width: 50, height: 50 },
  ]);

  layout = closePane(layout, "upper-right");
  expect(positionPanes(layout)).toEqual([
    { paneId: "left", content: terminal, x: 0, y: 0, width: 50, height: 100 },
    { paneId: "lower-right", content: custom, x: 50, y: 0, width: 50, height: 100 },
  ]);
  expect(closePane(closePane(layout, "lower-right"), "left")).toEqual(blankPane("left"));
});

test("rejects invalid saved pane selections and duplicate pane IDs", () => {
  expect(readLayout({ paneId: "task", content: { ...task, id: "invalid" } })).toBeNull();
  expect(readLayout(splitPane(blankPane("left"), "left", "row", "left"))).toBeNull();
});

test("a right split keeps its source pane and restores the mod's task selection", () => {
  const diff = { kind: "mod", id: "bottleneck.code-diff", taskId: task.id } as const;
  const detail = setPaneContent(blankPane("detail"), "detail", task);
  const layout = splitPane(detail, "detail", "row", "diff", diff);

  expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  expect(positionPanes(layout)).toEqual([
    { paneId: "detail", content: task, x: 0, y: 0, width: 50, height: 100 },
    { paneId: "diff", content: diff, x: 50, y: 0, width: 50, height: 100 },
  ]);
  expect(closePane(layout, "diff")).toEqual(detail);
});

test("a mod opens on its own task, else its workspace's, so a picked mod needs no saved task", () => {
  const other = "01986d48-9f1f-702e-ad97-9dd80e951404";
  expect(modTaskId(custom, task.id)).toBe(task.id);
  expect(modTaskId({ ...custom, taskId: other }, task.id)).toBe(other);
  expect(modTaskId(custom, undefined)).toBeUndefined();
  expect(modTaskId(task, task.id)).toBeUndefined();
});

test("a mod can update its adjacent pane without replacing other panes, and its data is saved", () => {
  const source = setPaneContent(blankPane("source"), "source", custom);
  const manual = splitPane(source, "source", "row", "manual", terminal);
  const opened = openAdjacentMod(manual, "source", terminal.id, '"first"', "receiver");
  const updated = openAdjacentMod(opened, "source", terminal.id, '"second"', "unused");
  expect(positionPanes(updated).map(({ paneId, paneData }) => [paneId, paneData])).toEqual([
    ["source", undefined],
    ["receiver", '"second"'],
    ["manual", undefined],
  ]);
  const restored = readLayout(JSON.parse(JSON.stringify(updated)))!;
  expect(positionPanes(restored)[1]).toMatchObject({
    paneId: "receiver",
    openedFrom: "source",
    paneData: '"second"',
  });
  expect(
    positionPanes(openAdjacentMod(restored, "source", terminal.id, '"third"', "unused"))[1],
  ).toMatchObject({ paneId: "receiver", paneData: '"third"' });
});

test("a mod's saved pane data lasts until the pane shows something else", () => {
  const pane = setPaneContent(blankPane("a"), "a", custom);
  const saved = setPaneData(pane, "a", '{"projectId":"p"}');
  expect(readLayout(JSON.parse(JSON.stringify(saved)))).toEqual({
    ...pane,
    paneData: '{"projectId":"p"}',
  });
  expect(setPaneData(saved, "a", '{"projectId":"p"}')).toBe(saved);
  expect(setPaneContent(saved, "a", terminal)).toEqual({ paneId: "a", content: terminal });
});

test("a task workspace always restores with its task's details", () => {
  const diff = { kind: "mod", id: "bottleneck.code-diff", taskId: task.id } as const;
  const detail = { paneId: "a", content: task };
  expect(showTask(blankPane("a"), task.id, "new")).toEqual(detail);

  const beside = splitPane(detail, "a", "row", "b", diff);
  expect(showTask(beside, task.id, "new")).toBe(beside);
  // Clearing or closing the task's pane leaves a layout without it.
  expect(showTask(setPaneContent(beside, "a", null), task.id, "new")).toEqual(beside);
  const alone = closePane(beside, "a");
  expect(showTask(alone, task.id, "new")).toEqual({
    split: "row",
    first: { paneId: "new", content: task },
    second: alone,
  });
});

test("resizes one split, saves it, and keeps it when other panes change", () => {
  let layout = splitPane(blankPane("left"), "left", "row", "upper-right");
  layout = splitPane(layout, "upper-right", "column", "lower-right");
  layout = resizeSplit(layout, [], 0.25);
  layout = resizeSplit(layout, ["second"], 0.75);

  expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  expect(positionPanes(layout)).toEqual([
    { paneId: "left", content: null, x: 0, y: 0, width: 25, height: 100 },
    { paneId: "upper-right", content: null, x: 25, y: 0, width: 75, height: 75 },
    { paneId: "lower-right", content: null, x: 25, y: 75, width: 75, height: 25 },
  ]);
  expect(positionSplits(layout)).toEqual([
    { path: [], split: "row", ratio: 0.25, x: 0, y: 0, width: 100, height: 100 },
    { path: ["second"], split: "column", ratio: 0.75, x: 25, y: 0, width: 75, height: 100 },
  ]);

  layout = closePane(setPaneContent(layout, "left", terminal), "lower-right");
  expect(positionPanes(layout)).toEqual([
    { paneId: "left", content: terminal, x: 0, y: 0, width: 25, height: 100 },
    { paneId: "upper-right", content: null, x: 25, y: 0, width: 75, height: 100 },
  ]);
});

test("ignores a resize that changes nothing or whose split is gone", () => {
  const layout = resizeSplit(splitPane(blankPane("a"), "a", "row", "b"), [], 0.3);
  expect(resizeSplit(layout, [], 0.3)).toBe(layout);
  expect(resizeSplit(layout, ["second"], 0.6)).toBe(layout);
});

test("rejects saved ratios that would hide a pane", () => {
  const layout = splitPane(blankPane("a"), "a", "row", "b");
  for (const ratio of [0, 1, -1, "0.5"]) expect(readLayout({ ...layout, ratio })).toBeNull();
});

test("a dragged border follows the pointer and leaves room on both sides", () => {
  expect(dragRatio(0.5, 100, 1000)).toBeCloseTo(0.6);
  expect(dragRatio(0.5, -900, 1000)).toBeCloseTo(0.1);
  expect(dragRatio(0.5, 900, 1000)).toBeCloseTo(0.9);
  // Too small for two minimum panes, so it stays even.
  expect(dragRatio(0.5, 40, 150)).toBe(0.5);
});

test.each([
  ["left", "row", "source", "target"],
  ["right", "row", "target", "source"],
  ["top", "column", "source", "target"],
  ["bottom", "column", "target", "source"],
] as const)(
  "moves a pane to the %s edge and keeps its content and ID",
  (edge, split, first, second) => {
    const source = { paneId: "source", content: { ...custom, taskId: task.id } };
    const target = { paneId: "target", content: task };
    const layout = splitPane(source, "source", "column", "target", task);
    const moved = movePane(layout, "source", "target", edge);
    expect(moved).toEqual({
      split,
      first: first === "source" ? source : target,
      second: second === "source" ? source : target,
    });
    expect(readLayout(JSON.parse(JSON.stringify(moved)))).toEqual(moved);
  },
);

test("moving across branches collapses the old split and keeps other split ratios", () => {
  let layout = splitPane(blankPane("left"), "left", "row", "right");
  layout = splitPane(layout, "left", "column", "moving", terminal);
  layout = splitPane(layout, "right", "column", "target");
  layout = resizeSplit(layout, [], 0.6);
  layout = resizeSplit(layout, ["second"], 0.3);

  const moved = movePane(layout, "moving", "target", "left");
  expect(positionSplits(moved).map(({ path, split, ratio }) => ({ path, split, ratio }))).toEqual([
    { path: [], split: "row", ratio: 0.6 },
    { path: ["second"], split: "column", ratio: 0.3 },
    { path: ["second", "second"], split: "row", ratio: 0.5 },
  ]);
  expect(positionPanes(moved).map(({ paneId }) => paneId)).toEqual([
    "left",
    "right",
    "moving",
    "target",
  ]);
  expect(movePane(layout, "moving", "moving", "bottom")).toBe(layout);
  expect(movePane(layout, "moving", "missing", "bottom")).toBe(layout);
  expect(movePane(layout, "missing", "target", "bottom")).toBe(layout);
});

test("chooses the nearest edge relative to the pane's proportions", () => {
  expect(dropEdge(40, 30, 200, 100)).toBe("left");
  expect(dropEdge(160, 30, 200, 100)).toBe("right");
  expect(dropEdge(110, 10, 200, 100)).toBe("top");
  expect(dropEdge(90, 90, 200, 100)).toBe("bottom");
});

test("restores a browser pane with or without its last page", () => {
  const blank = { kind: "browser" } as const;
  const page = { kind: "browser", url: "http://localhost:3000/" } as const;
  const layout = splitPane(
    setPaneContent(blankPane("left"), "left", blank),
    "left",
    "row",
    "right",
    page,
  );
  expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  expect(readLayout({ paneId: "left", content: { kind: "browser", url: 3000 } })).toBeNull();
  const file = { kind: "browser", url: "file:///site/index.html" } as const;
  expect(browserContent(file.url)).toEqual(file);
});

test("an oversized redirect clears only the browser URL on save and restore", () => {
  const url = "https://example.com/" + "q".repeat(8192);
  expect(browserContent(url)).toEqual({ kind: "browser" });
  const layout = splitPane(
    setPaneContent(blankPane("left"), "left", task),
    "left",
    "row",
    "right",
    { kind: "browser", url },
  );
  expect(readLayout(layout)).toEqual(setPaneContent(layout, "right", { kind: "browser" }));
});

test("restores Files with the selected task link or project file", () => {
  const taskId = "01900000-0000-7000-8000-000000000001";
  const link = {
    kind: "files",
    taskId,
    selection: { kind: "link", href: "docs/plan.md" },
  } as const;
  const file = {
    kind: "files",
    projectId: taskId,
    selection: { kind: "entry", path: "src/index.ts" },
  } as const;
  const layout = splitPane({ paneId: "left", content: link }, "left", "row", "right", file);
  expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
});
