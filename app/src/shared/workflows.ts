import {
  DEFAULT_WORKFLOW_ID,
  DEFAULT_WORKFLOW_NAME,
  workflowAssignmentsSchema,
  type BoardColumn,
  type BoardLayout,
  type WorkflowAssignments,
} from "#schema";

import {
  boardLayoutKey,
  findColumn,
  previousBoardLayoutKey,
  stackSide,
  tidyStacks,
  type LayoutIssue,
} from "./board-layout.js";
import type { ProjectGroup } from "./project-groups.js";

/** App setting holding one workflow other than Default, as `{ name, layout, previous }`. */
export const workflowKeyPrefix = "board.workflow.";
export const workflowKey = (id: string) => `${workflowKeyPrefix}${id}`;
/** App setting: the workflow chosen for each project and group. */
export const workflowAssignmentsKey = "board.assignments";

/** Whether only the board service writes this setting, which keeps unchecked rules out of it. */
export const isBoardSetting = (key: string) =>
  key === boardLayoutKey ||
  key === previousBoardLayoutKey ||
  key === workflowAssignmentsKey ||
  key.startsWith(workflowKeyPrefix);

export interface Workflow {
  id: string;
  name: string;
  layout: BoardLayout;
}

/** Every workflow, Default first. */
export const allWorkflows = (board: {
  layout: BoardLayout;
  workflows: readonly Workflow[];
}): Workflow[] => [
  { id: DEFAULT_WORKFLOW_ID, name: DEFAULT_WORKFLOW_NAME, layout: board.layout },
  ...board.workflows,
];

/**
 * The workflows these projects use, Default first. A group without projects shows its own. There
 * is always at least one.
 */
export function workflowsInView(
  board: {
    layout: BoardLayout;
    workflows: readonly Workflow[];
    projectWorkflows: Readonly<Record<string, string>>;
  },
  projectIds: readonly string[],
  groupWorkflow: string = DEFAULT_WORKFLOW_ID,
): Workflow[] {
  const all = allWorkflows(board);
  const used = new Set(projectIds.map((id) => board.projectWorkflows[id] ?? DEFAULT_WORKFLOW_ID));
  if (used.size === 0) used.add(groupWorkflow);
  const shown = all.filter(({ id }) => used.has(id));
  return shown.length > 0 ? shown : all.slice(0, 1);
}

export function readAssignments(value: unknown): WorkflowAssignments {
  const parsed = workflowAssignmentsSchema.safeParse(value);
  return parsed.success ? parsed.data : { groups: {}, projects: {} };
}

/**
 * The workflow a project uses: its own choice, then its group's, then Default. A choice whose
 * workflow is gone counts as none.
 */
export function workflowIdFor(
  projectId: string,
  assignments: WorkflowAssignments,
  groups: readonly ProjectGroup[],
  known: ReadonlySet<string>,
): string {
  const group = groups.find(({ projectIds }) => projectIds.includes(projectId));
  const choices = [assignments.projects[projectId], group && assignments.groups[group.id]];
  return (
    choices.find((id) => id !== undefined && (id === DEFAULT_WORKFLOW_ID || known.has(id))) ??
    DEFAULT_WORKFLOW_ID
  );
}

/**
 * One board that shows every column of these workflows once. The first keeps its order, and each
 * other column goes after the one it follows in its own workflow. Only its columns' looks are
 * meaningful: each card follows the rules of its own workflow.
 */
export function mergeLayouts(layouts: readonly BoardLayout[]): BoardLayout {
  const [first, ...rest] = layouts as [BoardLayout, ...BoardLayout[]];
  const columns = [...first.columns];
  const indexOf = (item: BoardColumn | undefined) =>
    item ? columns.findIndex(({ id }) => id === item.id) : -1;
  for (const layout of rest)
    layout.columns.forEach((item, position) => {
      if (indexOf(item) >= 0) return;
      const side = stackSide(item);
      const below = side === "next" ? indexOf(layout.columns[position + 1]) : -1;
      let index = below >= 0 ? below : indexOf(layout.columns[position - 1]) + 1;
      // The first column goes before the one it leads to.
      if (position === 0 && below < 0)
        index = Math.max(
          0,
          columns.findIndex(({ id }) => findColumn(layout, id)),
        );
      // A column with its own place doesn't split a stack.
      if (!side)
        while (
          index > 0 &&
          index < columns.length &&
          (stackSide(columns[index]!) === "previous" || stackSide(columns[index - 1]!) === "next")
        )
          index++;
      columns.splice(index, 0, item);
    });
  return rest.length === 0 ? first : { ...first, columns: tidyStacks(columns) };
}

const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** Gives the columns that `source` also has its names, colors, and visibility. */
export function withSharedLooks(layout: BoardLayout, source: BoardLayout): BoardLayout {
  return {
    ...layout,
    columns: layout.columns.map((item) => {
      const shared = findColumn(source, item.id);
      return shared ? { ...item, name: shared.name, tone: shared.tone, show: shared.show } : item;
    }),
  };
}

/** Different columns that would share a name on a board that shows several workflows. */
export function checkSharedNames(layout: BoardLayout, others: readonly Workflow[]): LayoutIssue[] {
  const issues = new Map<string, LayoutIssue>();
  for (const other of others)
    for (const theirs of withSharedLooks(other.layout, layout).columns)
      for (const item of layout.columns)
        if (item.id !== theirs.id && sameName(item.name, theirs.name))
          issues.set(item.id, {
            columnId: item.id,
            message: findColumn(layout, theirs.id)
              ? `Two columns are named “${item.name}”. Rename one.`
              : `The ${other.name} workflow already has a “${theirs.name}” column. Rename this one, or remove it and add that column instead.`,
          });
  return [...issues.values()];
}

/**
 * Makes a new layout share columns with the other workflows: a column named like one of theirs
 * becomes that column, and shared columns keep the look they have.
 */
export function shareColumns(layout: BoardLayout, others: readonly Workflow[]): BoardLayout {
  const theirs = others.flatMap((other) => other.layout.columns);
  let json = JSON.stringify(layout);
  for (const { id, name } of layout.columns) {
    if (theirs.some((item) => item.id === id)) continue;
    const match = theirs.find((item) => sameName(item.name, name));
    if (match && !findColumn(layout, match.id)) json = json.replaceAll(id, match.id);
  }
  return others.reduceRight(
    (shared, other) => withSharedLooks(shared, other.layout),
    JSON.parse(json) as BoardLayout,
  );
}
