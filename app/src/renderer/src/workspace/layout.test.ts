import { expect, test } from "vitest";

import {
  blankPane,
  browserContent,
  closePane,
  dragRatio,
  dropEdge,
  type Layout,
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
  taskTabLayout,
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
    {
      path: [],
      split: "row",
      ratio: 0.25,
      before: 0.25,
      after: 0.75,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    },
    {
      path: ["second"],
      split: "column",
      ratio: 0.75,
      before: 0.75,
      after: 0.25,
      x: 25,
      y: 0,
      width: 75,
      height: 100,
    },
  ]);

  layout = closePane(setPaneContent(layout, "left", terminal), "lower-right");
  expect(positionPanes(layout)).toEqual([
    { paneId: "left", content: terminal, x: 0, y: 0, width: 25, height: 100 },
    { paneId: "upper-right", content: null, x: 25, y: 0, width: 75, height: 100 },
  ]);
});

const widths = (layout: Layout) => positionPanes(layout).map(({ width }) => width);
function expectWidths(layout: Layout, expected: number[]) {
  const actual = widths(layout);
  expect(actual).toHaveLength(expected.length);
  expected.forEach((width, index) => expect(actual[index]).toBeCloseTo(width));
}

test.each(["a", "b"])("panes in a row stay even as %s is split and panes close", (target) => {
  const two = splitPane(blankPane("a"), "a", "row", "b");
  const three = splitPane(two, target, "row", "c");
  expectWidths(three, [100 / 3, 100 / 3, 100 / 3]);
  const four = splitPane(three, "c", "row", "d");
  expectWidths(four, [25, 25, 25, 25]);
  for (const id of ["a", "b", "c", "d"])
    expectWidths(closePane(four, id), [100 / 3, 100 / 3, 100 / 3]);
  expect(closePane(three, "c")).toEqual(two);
});

test("splitting across a row leaves the row alone, and a split inside it keeps its width", () => {
  let layout = splitPane(blankPane("a"), "a", "row", "b");
  layout = splitPane(layout, "b", "column", "c");
  expectWidths(layout, [50, 50, 50]);
  layout = splitPane(layout, "c", "row", "d");
  expectWidths(layout, [50, 50, 25, 25]);
  // The column counts as one member of the outer row.
  layout = splitPane(layout, "a", "row", "e");
  expectWidths(layout, [100 / 3, 100 / 3, 100 / 3, 100 / 6, 100 / 6]);
});

test("a new pane takes an even share and resized panes keep their proportions", () => {
  const resized = resizeSplit(splitPane(blankPane("a"), "a", "row", "b"), [], 0.75);
  const layout = splitPane(resized, "b", "row", "c");
  expectWidths(layout, [50, 100 / 6, 100 / 3]);
  expectWidths(closePane(layout, "c"), [75, 25]);
});

test("moving a pane within a row and restoring a task's details keep the row even", () => {
  let layout = splitPane(blankPane("a"), "a", "row", "b", terminal);
  layout = setPaneContent(splitPane(layout, "b", "row", "c", custom), "a", terminal);
  const moved = movePane(layout, "a", "c", "right");
  expect(positionPanes(moved).map(({ paneId }) => paneId)).toEqual(["b", "c", "a"]);
  expectWidths(moved, [100 / 3, 100 / 3, 100 / 3]);
  expectWidths(showTask(layout, task.id, "new"), [25, 25, 25, 25]);
});

test.each(["a", "b"])("dragging a border resizes only the panes beside it (split %s)", (target) => {
  // Splitting "a" or "b" nests the row on the left or the right.
  const three = splitPane(splitPane(blankPane("a"), "a", "row", "b"), target, "row", "c");
  const four = splitPane(three, "c", "row", "d");
  const row = positionPanes(four);
  for (const [index, pane] of row.slice(0, -1).entries()) {
    const border = pane.x + pane.width;
    const split = positionSplits(four).find(
      ({ x, width, ratio }) => Math.abs(x + width * ratio - border) < 0.001,
    )!;
    const drag = (delta: number) =>
      resizeSplit(four, split.path, dragRatio(split, delta, split.width * 10));
    const expected = (delta: number) =>
      row.map((_, i) => 25 + (i === index ? delta : i === index + 1 ? -delta : 0));
    expectWidths(drag(100), expected(10));
    expectWidths(drag(-100), expected(-10));
    // Stops at 100 of the row's 1000 pixels instead of pushing the panes beyond.
    expectWidths(drag(900), expected(15));
    expectWidths(drag(-900), expected(-15));
  }
});

test("dragging a border beside a column resizes only the column's panes that touch it", () => {
  let layout = splitPane(blankPane("a"), "a", "row", "b");
  layout = splitPane(layout, "b", "column", "d");
  layout = splitPane(layout, "b", "row", "c");
  expectWidths(layout, [50, 25, 25, 50]);
  expectWidths(resizeSplit(layout, [], 0.6), [60, 15, 25, 40]);
  const [border] = positionSplits(layout);
  expect(dragRatio(border!, 900, 1000)).toBeCloseTo(0.65);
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
  const even = { ratio: 0.5, before: 0.5, after: 0.5 };
  expect(dragRatio(even, 100, 1000)).toBeCloseTo(0.6);
  expect(dragRatio(even, -900, 1000)).toBeCloseTo(0.1);
  expect(dragRatio(even, 900, 1000)).toBeCloseTo(0.9);
  // Too small for two minimum panes, so it stays even.
  expect(dragRatio(even, 40, 150)).toBe(0.5);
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

test("a task's tab keeps its workspace's panes, and names the task on those that followed it", () => {
  const other = "01986d48-9f1f-702e-ad97-9dd80e951404";
  let saved = setPaneContent(blankPane("detail"), "detail", task);
  saved = splitPane(saved, "detail", "row", "shell", terminal, {
    openedFrom: "detail",
    paneData: "{}",
  });
  saved = splitPane(saved, "shell", "column", "files", { kind: "files" });
  saved = splitPane(saved, "files", "column", "other", { ...custom, taskId: other });
  saved = splitPane(saved, "other", "row", "list", { kind: "task-list" });
  const untouched = structuredClone(saved);

  const tab = taskTabLayout(saved, task.id, "new");
  const expected = setPaneContent(saved, "files", { kind: "files", taskId: task.id });
  expect(positionPanes(tab)).toEqual(
    positionPanes(expected).map((pane) =>
      pane.paneId === "shell" ? { ...pane, content: { ...terminal, taskId: task.id } } : pane,
    ),
  );
  expect(readLayout(JSON.parse(JSON.stringify(tab)))).toEqual(tab);
  expect(saved).toEqual(untouched);
});

test("a task's tab always shows the task, even without a saved workspace", () => {
  expect(taskTabLayout(null, task.id, "new")).toEqual({ paneId: "new", content: task });
  const list: Layout = { paneId: "list", content: { kind: "task-list" } };
  expect(positionPanes(taskTabLayout(list, task.id, "new")).map(({ content }) => content)).toEqual([
    task,
    list.content,
  ]);
});
