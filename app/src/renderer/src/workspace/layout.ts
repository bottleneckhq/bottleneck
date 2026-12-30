import { uuidV7Schema } from "#schema";
import { z } from "zod";

import { paneDataSchema } from "../../../contract/mod/index";
import { isBrowsableUrl, maxBrowserUrlLength } from "../../../shared/browser";
import { fileSelectionSchema } from "../../../shared/files";
import { taskWorkspaceKey } from "../../../shared/task-settings";

export type LayoutSetting = { scope: "app"; projectId: null; key: string };
export const tabLayoutSetting = (tabId: string) =>
  ({ scope: "app", projectId: null, key: `ui.workspaceTabs.${tabId}` }) as const;
export const taskLayoutSetting = (taskId: string) =>
  ({ scope: "app", projectId: null, key: taskWorkspaceKey(taskId) }) as const;

/** A redirect can exceed the IPC limit. Keep the pane even if its URL cannot reopen. */
export function browserContent(url?: string): { kind: "browser"; url?: string } {
  return url && url.length <= maxBrowserUrlLength && isBrowsableUrl(url)
    ? { kind: "browser", url }
    : { kind: "browser" };
}

const contentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task"), id: uuidV7Schema }),
  z.object({ kind: z.literal("epic"), id: uuidV7Schema }),
  z.object({ kind: z.literal("task-list") }),
  z.object({
    kind: z.literal("files"),
    taskId: z.exactOptional(uuidV7Schema),
    projectId: z.exactOptional(uuidV7Schema),
    selection: z.exactOptional(fileSelectionSchema),
  }),
  z.object({
    kind: z.literal("mod"),
    id: z.string().min(1).max(100),
    taskId: z.exactOptional(uuidV7Schema),
  }),
  // The page it last showed, so it opens there again.
  z
    .object({ kind: z.literal("browser"), url: z.exactOptional(z.string()) })
    .transform(({ url }) => browserContent(url)),
]);
export type PaneContent = z.infer<typeof contentSchema>;
export type SplitDirection = "row" | "column";
export type DropEdge = "left" | "right" | "top" | "bottom";

const paneSchema = z.object({
  paneId: z.string().min(1),
  content: contentSchema.nullable(),
  openedFrom: z.exactOptional(z.string().min(1)),
  /** JSON the pane's mod saved, or was opened with. */
  paneData: z.exactOptional(paneDataSchema),
});
type Pane = z.infer<typeof paneSchema>;
/** `ratio` is the first side's share of the split. An even split omits it. */
type Split = { split: SplitDirection; ratio?: number; first: Layout; second: Layout };
export type Layout = Pane | Split;
/** The sides to follow from the root to reach a split. */
type SplitPath = readonly ("first" | "second")[];

const layoutSchema: z.ZodType<Layout> = z.union([
  paneSchema,
  z.object({
    split: z.enum(["row", "column"]),
    ratio: z.exactOptional(z.number().gt(0).lt(1)),
    get first() {
      return layoutSchema;
    },
    get second() {
      return layoutSchema;
    },
  }),
]);

/** The task a pane's mod opens on: the one it was opened for, else the workspace's own. */
export function modTaskId(
  content: PaneContent | null,
  workspaceTaskId: string | undefined,
): string | undefined {
  return content?.kind === "mod" ? (content.taskId ?? workspaceTaskId) : undefined;
}

export function blankPane(paneId: string): Pane {
  return { paneId, content: null };
}

export function readLayout(value: unknown): Layout | null {
  const parsed = layoutSchema.safeParse(value);
  if (!parsed.success) return null;
  const panes = positionPanes(parsed.data);
  return new Set(panes.map(({ paneId }) => paneId)).size === panes.length ? parsed.data : null;
}

function editPane(layout: Layout, paneId: string, edit: (pane: Pane) => Layout): Layout {
  if (!("split" in layout)) return layout.paneId === paneId ? edit(layout) : layout;
  const first = editPane(layout.first, paneId, edit);
  const second = editPane(layout.second, paneId, edit);
  if (first === layout.first && second === layout.second) return layout;
  return { ...layout, first, second };
}

/** How many panes or cross splits share a row or column made of nested same-direction splits. */
function countRun(layout: Layout, direction: SplitDirection): number {
  if (!("split" in layout) || layout.split !== direction) return 1;
  return countRun(layout.first, direction) + countRun(layout.second, direction);
}

function splitAt(split: SplitDirection, ratio: number, first: Layout, second: Layout): Split {
  const even = Math.abs(ratio - 0.5) < 1e-9;
  return { split, ...(!even && { ratio }), first, second };
}

/** A pane's place in its row or column, whose sizes add up to 1 before an edit. */
type Run = { direction: SplitDirection | null; count: number; size: number };
type Sized = { layout: Layout; size: number };

/**
 * Add or remove a pane, then refit its row or column so the other panes keep their sizes relative
 * to each other. Even panes stay even, and resized ones keep their proportions.
 */
function editRun(
  layout: Layout,
  paneId: string,
  edit: (pane: Pane, run: Run) => Sized | null,
): Layout | null {
  function visit(node: Layout, run: Run): Sized | null {
    if (!("split" in node))
      return node.paneId === paneId ? edit(node, run) : { layout: node, size: run.size };
    const { split, ratio = 0.5 } = node;
    const sameRun = split === run.direction;
    const { count, size } = sameRun ? run : { count: countRun(node, split), size: 1 };
    const firstSize = size * ratio;
    const secondSize = size - firstSize;
    const first = visit(node.first, { direction: split, count, size: firstSize });
    const second = visit(node.second, { direction: split, count, size: secondSize });
    // A cross split keeps its own size in the run around it, whatever changes inside it.
    const outerSize = (inner: number) => (sameRun ? inner : run.size);
    if (!first || !second) {
      const rest = first ?? second;
      return rest && { layout: rest.layout, size: outerSize(rest.size) };
    }
    if (first.layout === node.first && second.layout === node.second)
      return { layout: node, size: run.size };
    const total = first.size + second.size;
    const resized = first.size !== firstSize || second.size !== secondSize;
    return {
      layout: resized
        ? splitAt(split, first.size / total, first.layout, second.layout)
        : { ...node, first: first.layout, second: second.layout },
      size: outerSize(total),
    };
  }
  return visit(layout, { direction: null, count: 1, size: 1 })?.layout ?? null;
}

/** Put a pane beside another, with an equal share of the row or column it joins. */
function insertPane(
  layout: Layout,
  targetId: string,
  split: SplitDirection,
  pane: Pane,
  before = false,
): Layout {
  return editRun(layout, targetId, (target, run) => {
    const joins = run.direction === split;
    const size = joins ? run.size : 1;
    const added = joins ? 1 / run.count : 1;
    const total = size + added;
    return {
      layout: before
        ? splitAt(split, added / total, pane, target)
        : splitAt(split, size / total, target, pane),
      size: joins ? total : run.size,
    };
  })!;
}

export function splitPane(
  layout: Layout,
  paneId: string,
  split: SplitDirection,
  newId: string,
  content: PaneContent | null = null,
  launch?: { openedFrom: string; paneData: string },
): Layout {
  return insertPane(layout, paneId, split, { paneId: newId, content, ...launch });
}

export function setPaneContent(
  layout: Layout,
  paneId: string,
  content: PaneContent | null,
): Layout {
  return editPane(layout, paneId, (pane) => ({ paneId: pane.paneId, content }));
}

/** Replace the data a pane's mod keeps. Choosing other content for the pane discards it. */
export function setPaneData(layout: Layout, paneId: string, paneData: string): Layout {
  return editPane(layout, paneId, (pane) =>
    pane.paneData === paneData ? pane : { ...pane, paneData },
  );
}

/** Add a task's details to a layout without them: in its first blank pane, else on the left. */
export function showTask(layout: Layout, taskId: string, newId: string): Layout {
  const panes = positionPanes(layout);
  if (panes.some(({ content }) => content?.kind === "task" && content.id === taskId)) return layout;
  const task: PaneContent = { kind: "task", id: taskId };
  const blank = panes.find(({ content }) => !content);
  return blank
    ? setPaneContent(layout, blank.paneId, task)
    : splitAt("row", 1 / (countRun(layout, "row") + 1), { paneId: newId, content: task }, layout);
}

/** Name a task on the panes that otherwise follow their workspace's assigned task. */
function assignTask(layout: Layout, taskId: string): Layout {
  if ("split" in layout)
    return {
      ...layout,
      first: assignTask(layout.first, taskId),
      second: assignTask(layout.second, taskId),
    };
  const { content } = layout;
  if ((content?.kind !== "mod" && content?.kind !== "files") || content.taskId) return layout;
  return { ...layout, content: { ...content, taskId } };
}

/**
 * A task's workspace as a workspace tab shows it, from the layout it saved, if any. A tab has no
 * assigned task, so its panes name the task. They keep their IDs, so a terminal opens in the
 * folder its pane was last in.
 */
export function taskTabLayout(saved: Layout | null, taskId: string, newId: string): Layout {
  return assignTask(showTask(saved ?? blankPane(newId), taskId, newId), taskId);
}

export function closePane(layout: Layout, paneId: string): Layout {
  return editRun(layout, paneId, () => null) ?? blankPane(paneId);
}

/** Move a pane as-is, closing its old place and splitting the destination. */
export function movePane(layout: Layout, paneId: string, targetId: string, edge: DropEdge): Layout {
  if (paneId === targetId) return layout;
  const panes = positionPanes(layout);
  const source = panes.find((pane) => pane.paneId === paneId);
  if (!source || !panes.some((pane) => pane.paneId === targetId)) return layout;
  const { content, openedFrom, paneData } = source;
  const moving = {
    paneId,
    content,
    ...(openedFrom !== undefined && { openedFrom }),
    ...(paneData !== undefined && { paneData }),
  };
  const split = edge === "left" || edge === "right" ? "row" : "column";
  const before = edge === "left" || edge === "top";
  return insertPane(closePane(layout, paneId), targetId, split, moving, before);
}

/** Compare distances relative to the pane's width and height. */
export function dropEdge(x: number, y: number, width: number, height: number): DropEdge {
  const dx = x / width - 0.5;
  const dy = y / height - 0.5;
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? "left" : "right";
  return dy < 0 ? "top" : "bottom";
}

/**
 * Refit a side of a split to `scale` times its size by resizing only the panes at its `edge`, the
 * one that moved. The rest keep their size.
 */
function resizeEdge(
  node: Layout,
  direction: SplitDirection,
  edge: "first" | "second",
  scale: number,
): Layout {
  if (!("split" in node)) return node;
  if (node.split !== direction)
    return {
      ...node,
      first: resizeEdge(node.first, direction, edge, scale),
      second: resizeEdge(node.second, direction, edge, scale),
    };
  const { ratio = 0.5 } = node;
  const share = edge === "first" ? ratio : 1 - ratio;
  const resized = 1 - (1 - share) / scale;
  // No room left at the edge, which a drag's limits prevent. Shrink the whole side instead.
  if (resized <= 0) return node;
  return {
    ...node,
    ratio: edge === "first" ? resized : 1 - resized,
    [edge]: resizeEdge(node[edge], direction, edge, (resized * scale) / share),
  };
}

/** The share of a side taken by the narrowest pane at its `edge`. */
function edgeShare(node: Layout, direction: SplitDirection, edge: "first" | "second"): number {
  if (!("split" in node)) return 1;
  if (node.split !== direction)
    return Math.min(
      edgeShare(node.first, direction, edge),
      edgeShare(node.second, direction, edge),
    );
  const { ratio = 0.5 } = node;
  return (edge === "first" ? ratio : 1 - ratio) * edgeShare(node[edge], direction, edge);
}

/** Move a split's border. Only the panes touching it change size. */
export function resizeSplit(layout: Layout, path: SplitPath, ratio: number): Layout {
  if (!("split" in layout)) return layout;
  const [side, ...rest] = path;
  if (!side) {
    const { split, ratio: old = 0.5 } = layout;
    if (old === ratio) return layout;
    return {
      ...layout,
      ratio,
      first: resizeEdge(layout.first, split, "second", ratio / old),
      second: resizeEdge(layout.second, split, "first", (1 - ratio) / (1 - old)),
    };
  }
  const child = resizeSplit(layout[side], rest, ratio);
  return child === layout[side] ? layout : { ...layout, [side]: child };
}

const minPaneSize = 100;

/** Move a split's border by `delta` pixels, keeping room for the panes on both sides of it. */
export function dragRatio(
  { ratio, before, after }: Pick<PositionedSplit, "ratio" | "before" | "after">,
  delta: number,
  size: number,
): number {
  if (size <= 0) return ratio;
  const min = Math.min(minPaneSize / size, (before + after) / 2);
  return ratio + Math.min(Math.max(delta / size, min - before), after - min);
}

type Bounds = { x: number; y: number; width: number; height: number };
type PositionedPane = Pane & Bounds;
export type PositionedSplit = Bounds & {
  path: SplitPath;
  split: SplitDirection;
  ratio: number;
  /** The shares of the split taken by the narrowest panes touching each side of its border. */
  before: number;
  after: number;
};

function position(layout: Layout) {
  const panes: PositionedPane[] = [];
  const splits: PositionedSplit[] = [];
  function visit(node: Layout, bounds: Bounds, path: SplitPath) {
    if (!("split" in node)) {
      panes.push({ ...node, ...bounds });
      return;
    }
    const { split, ratio = 0.5 } = node;
    const { x, y, width, height } = bounds;
    splits.push({
      ...bounds,
      path,
      split,
      ratio,
      before: ratio * edgeShare(node.first, split, "second"),
      after: (1 - ratio) * edgeShare(node.second, split, "first"),
    });
    const first = split === "row" ? width * ratio : height * ratio;
    const [firstBounds, secondBounds] =
      split === "row"
        ? [
            { x, y, width: first, height },
            { x: x + first, y, width: width - first, height },
          ]
        : [
            { x, y, width, height: first },
            { x, y: y + first, width, height: height - first },
          ];
    visit(node.first, firstBounds, [...path, "first"]);
    visit(node.second, secondBounds, [...path, "second"]);
  }
  visit(layout, { x: 0, y: 0, width: 100, height: 100 }, []);
  return { panes, splits };
}

/** Keep pane elements as stable siblings even when a split adds or removes a branch. */
export function positionPanes(layout: Layout): PositionedPane[] {
  return position(layout).panes;
}

/** Resized panes have fractional bounds, so edges that meet can differ by rounding. */
export function rightPane(
  panes: PositionedPane[],
  paneId: string,
  matches: (pane: PositionedPane) => boolean,
): PositionedPane | undefined {
  const source = panes.find((pane) => pane.paneId === paneId);
  if (!source) return;
  const aligned = (a: number, b: number) => Math.abs(a - b) < 0.001;
  return panes.find(
    (pane) =>
      aligned(pane.x, source.x + source.width) &&
      aligned(pane.y, source.y) &&
      aligned(pane.height, source.height) &&
      matches(pane),
  );
}

/** Reuse a pane opened by this source, leaving independently opened panes alone. */
export function openAdjacentMod(
  layout: Layout,
  sourceId: string,
  modId: string,
  data: string,
  newId: string,
): Layout {
  const existing = rightPane(
    positionPanes(layout),
    sourceId,
    ({ content, openedFrom }) =>
      content?.kind === "mod" && content.id === modId && openedFrom === sourceId,
  );
  const launch = { openedFrom: sourceId, paneData: data };
  if (!existing)
    return splitPane(layout, sourceId, "row", newId, { kind: "mod", id: modId }, launch);
  return setPaneData(layout, existing.paneId, data);
}

/** Each split's bounds, to place the border between its sides. */
export function positionSplits(layout: Layout): PositionedSplit[] {
  return position(layout).splits;
}
