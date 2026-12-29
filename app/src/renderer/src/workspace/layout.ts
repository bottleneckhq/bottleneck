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
/** `ratio` is the first side's share of the split. Splits start even and omit it. */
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

function editPane(
  layout: Layout,
  paneId: string,
  edit: (pane: Pane) => Layout | null,
): Layout | null {
  if (!("split" in layout)) return layout.paneId === paneId ? edit(layout) : layout;
  const first = editPane(layout.first, paneId, edit);
  const second = editPane(layout.second, paneId, edit);
  if (!first || !second) return first ?? second;
  if (first === layout.first && second === layout.second) return layout;
  return { ...layout, first, second };
}

export function splitPane(
  layout: Layout,
  paneId: string,
  split: SplitDirection,
  newId: string,
  content: PaneContent | null = null,
  launch?: { openedFrom: string; paneData: string },
): Layout {
  return editPane(layout, paneId, (pane) => ({
    split,
    first: pane,
    second: { paneId: newId, content, ...launch },
  }))!;
}

export function setPaneContent(
  layout: Layout,
  paneId: string,
  content: PaneContent | null,
): Layout {
  return editPane(layout, paneId, (pane) => ({ paneId: pane.paneId, content }))!;
}

/** Replace the data a pane's mod keeps. Choosing other content for the pane discards it. */
export function setPaneData(layout: Layout, paneId: string, paneData: string): Layout {
  return editPane(layout, paneId, (pane) =>
    pane.paneData === paneData ? pane : { ...pane, paneData },
  )!;
}

/** Add a task's details to a layout without them: in its first blank pane, else on the left. */
export function showTask(layout: Layout, taskId: string, newId: string): Layout {
  const panes = positionPanes(layout);
  if (panes.some(({ content }) => content?.kind === "task" && content.id === taskId)) return layout;
  const task: PaneContent = { kind: "task", id: taskId };
  const blank = panes.find(({ content }) => !content);
  return blank
    ? setPaneContent(layout, blank.paneId, task)
    : { split: "row", first: { paneId: newId, content: task }, second: layout };
}

export function closePane(layout: Layout, paneId: string): Layout {
  return editPane(layout, paneId, () => null) ?? blankPane(paneId);
}

/** Move a pane as-is, collapsing its old split and dividing the destination in two. */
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
  return editPane(closePane(layout, paneId), targetId, (target) => ({
    split,
    first: before ? moving : target,
    second: before ? target : moving,
  }))!;
}

/** Compare distances relative to the pane's width and height. */
export function dropEdge(x: number, y: number, width: number, height: number): DropEdge {
  const dx = x / width - 0.5;
  const dy = y / height - 0.5;
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? "left" : "right";
  return dy < 0 ? "top" : "bottom";
}

export function resizeSplit(layout: Layout, path: SplitPath, ratio: number): Layout {
  if (!("split" in layout)) return layout;
  const [side, ...rest] = path;
  if (!side) return layout.ratio === ratio ? layout : { ...layout, ratio };
  const child = resizeSplit(layout[side], rest, ratio);
  return child === layout[side] ? layout : { ...layout, [side]: child };
}

const minPaneSize = 100;

/** Move a split's border by `delta` pixels, keeping room for a pane on both sides. */
export function dragRatio(ratio: number, delta: number, size: number): number {
  if (size <= 0) return ratio;
  const min = Math.min(minPaneSize / size, 0.5);
  return Math.min(Math.max(ratio + delta / size, min), 1 - min);
}

type Bounds = { x: number; y: number; width: number; height: number };
type PositionedPane = Pane & Bounds;
export type PositionedSplit = Bounds & { path: SplitPath; split: SplitDirection; ratio: number };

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
    splits.push({ ...bounds, path, split, ratio });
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
