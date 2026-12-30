import {
  MAX_BOARD_COLUMNS,
  MAX_COLUMN_BUTTONS,
  MAX_COLUMN_RULES,
  uuidv7,
  type BoardColumn,
  type BoardLayout,
  type ButtonAction,
  type ColumnButton,
  type FinishRule,
  type NeedsInputRule,
  type Task,
} from "#schema";

import {
  canSend,
  checkLayout,
  findColumn,
  mainButton,
  relocateCards,
  finishes,
  resolveColumn,
  stackSide,
  tidyStacks,
  withStackSide,
  type LayoutIssue,
  type StackSide,
} from "../../../shared/board-layout";
import { checkSharedNames, mergeLayouts, type Workflow } from "../../../shared/workflows";

/** Unsaved changes to the board. */
export interface BoardDraft {
  layout: BoardLayout;
  /** Where the cards of each removed column go. */
  moves: Readonly<Record<string, string>>;
}

/** Preselect a move when all cards in a removed column have the same preset destination. */
export function draftFromPreset(
  saved: BoardLayout,
  layout: BoardLayout,
  tasks: readonly Pick<Task, "status" | "placement">[],
): BoardDraft {
  const destinations = new Map<string, string | null>();
  for (const task of tasks) {
    const { id } = resolveColumn(saved, task);
    if (findColumn(layout, id)) continue;
    const to = layout.landing[task.status];
    const previous = destinations.get(id);
    destinations.set(id, previous === undefined || previous === to ? to : null);
  }
  const moves: Record<string, string> = {};
  for (const [from, to] of destinations) {
    if (to !== null) moves[from] = to;
  }
  return { layout, moves };
}

export function updateColumn(
  layout: BoardLayout,
  id: string,
  changes: Partial<BoardColumn>,
): BoardLayout {
  return {
    ...layout,
    columns: layout.columns.map((item) => (item.id === id ? { ...item, ...changes } : item)),
  };
}

/** Moves a column to a position in the list. Stacked columns stay below the same one if they can. */
export function moveColumn(layout: BoardLayout, id: string, index: number): BoardLayout {
  const moving = findColumn(layout, id);
  if (!moving) return layout;
  const columns = layout.columns.filter((item) => item !== moving);
  columns.splice(Math.max(0, Math.min(index, columns.length)), 0, moving);
  const followed = columns.map((item, position) => {
    const side = stackSide(item);
    if (!side) return item;
    const above = layout.columns[layout.columns.indexOf(item) + (side === "next" ? 1 : -1)];
    if (above && above === columns[position - 1]) return withStackSide(item, "previous");
    if (above && above === columns[position + 1]) return withStackSide(item, "next");
    return item;
  });
  return { ...layout, columns: tidyStacks(followed) };
}

/** Stacks a column below the one before or after it, or gives it its own place. */
export function stackColumn(layout: BoardLayout, id: string, side: StackSide | null): BoardLayout {
  const index = layout.columns.findIndex((item) => item.id === id);
  const above = index + (side === "next" ? 1 : -1);
  const opposite = side === "next" ? "previous" : "next";
  const columns = layout.columns.map((item, position) => {
    if (position === index) return withStackSide(item, side);
    // Two columns can't be below each other.
    if (side && position === above && stackSide(item) === opposite)
      return withStackSide(item, null);
    return item;
  });
  return { ...layout, columns: tidyStacks(columns) };
}

/** A column of another workflow. */
export interface SharedColumn {
  column: BoardColumn;
  workflow: Workflow;
}

/** Columns of the other workflows that this one doesn't have, once each. */
export function columnsToShare(layout: BoardLayout, others: readonly Workflow[]): SharedColumn[] {
  const found = new Map<string, SharedColumn>();
  for (const workflow of others)
    for (const column of workflow.layout.columns)
      if (!findColumn(layout, column.id) && !found.has(column.id))
        found.set(column.id, { column, workflow });
  return [...found.values()];
}

/**
 * Adds a column after another one, or before the last column. It starts with a button to the next
 * column, so its cards aren't stuck. `from` is another workflow's column to use here too. It
 * goes where it is there, and does the same, except for moves to columns this workflow lacks.
 */
export function addColumn(
  layout: BoardLayout,
  afterId: string | null,
  { others = [], from }: { others?: readonly Workflow[]; from?: SharedColumn } = {},
): { layout: BoardLayout; id: string } | null {
  if (layout.columns.length >= MAX_BOARD_COLUMNS) return null;
  const names = new Set(
    [layout, ...others.map((other) => other.layout)].flatMap(({ columns }) =>
      columns.map(({ name }) => name.trim().toLocaleLowerCase()),
    ),
  );
  let name = "New column";
  for (let count = 2; names.has(name.toLocaleLowerCase()); count++) name = `New column ${count}`;
  const last = layout.columns.length - 1;
  const after = layout.columns.findIndex(({ id }) => id === afterId);
  const shared = from?.column;
  const theirs = from?.workflow.layout;
  const index = theirs
    ? mergeLayouts([
        layout,
        {
          ...theirs,
          columns: theirs.columns.filter(
            (item) => item.id === shared!.id || findColumn(layout, item.id),
          ),
        },
      ]).columns.findIndex((item) => item.id === shared!.id)
    : after < 0 || after >= last
      ? last
      : after + 1;
  const next = layout.columns[index];
  const id = shared?.id ?? uuidv7();
  const before = layout.columns[index - 1];
  // Between two stacked columns, joining the stack keeps it together.
  const side =
    next && stackSide(next) === "previous"
      ? "previous"
      : before && stackSide(before) === "next"
        ? "next"
        : null;
  const toNext: BoardColumn["buttons"] = next
    ? [{ label: null, action: next.arrival.action, to: next.id }]
    : [];
  let added: BoardColumn = {
    id,
    name,
    tone: "draft",
    show: "always",
    stacked: false,
    arrival: { action: "none" },
    whenFinished: null,
    buttons: toNext,
  };
  if (shared) {
    const { finishRules, needsInputRules, ...rest } = shared;
    const exists = ({ to }: { to: string }) => to === id || findColumn(layout, to) !== undefined;
    const kept = {
      finishRules: finishRules?.filter(exists) ?? [],
      needsInputRules: needsInputRules?.filter(exists) ?? [],
    };
    const buttons = shared.buttons.filter(exists);
    added = {
      ...rest,
      ...(kept.finishRules.length > 0 && { finishRules: kept.finishRules }),
      ...(kept.needsInputRules.length > 0 && { needsInputRules: kept.needsInputRules }),
      whenFinished:
        rest.whenFinished && exists({ to: rest.whenFinished }) ? rest.whenFinished : null,
      buttons: buttons.length > 0 || finishes(shared) ? buttons : toNext,
    };
  }
  const columns = [...layout.columns];
  columns.splice(index, 0, withStackSide(added, side));
  return { layout: { ...layout, columns }, id };
}

/** A column's two lists of rules, and what each holds. */
export interface ColumnRules {
  finishRules: FinishRule;
  needsInputRules: NeedsInputRule;
}

/**
 * What the rules in each list can check, in the order the editor offers them. No agent stops for
 * its budget yet, so that reason isn't offered.
 */
export const ruleConditions: { [List in keyof ColumnRules]: ColumnRules[List]["when"][] } = {
  finishRules: [
    { kind: "merge", unmerged: true },
    { kind: "merge", unmerged: false },
    { kind: "folder", changed: true },
    { kind: "folder", changed: false },
  ],
  needsInputRules: [
    { kind: "reason", reason: "question" },
    { kind: "reason", reason: "permission" },
    { kind: "reason", reason: "auth" },
  ],
};

/** Replaces one of a column's lists of rules. A column without rules stores no list. */
export function setRules<List extends keyof ColumnRules>(
  layout: BoardLayout,
  id: string,
  list: List,
  rules: readonly ColumnRules[List][],
): BoardLayout {
  return {
    ...layout,
    columns: layout.columns.map((item) => {
      if (item.id !== id) return item;
      const next = { ...item };
      delete next[list];
      return rules.length > 0 ? { ...next, [list]: rules } : next;
    }),
  };
}

/**
 * Adds a rule for something the list doesn't check yet, or returns null when there is nothing left.
 * It starts with the column the card would go to anyway.
 */
export function addRule<List extends keyof ColumnRules>(
  layout: BoardLayout,
  column: BoardColumn,
  list: List,
): BoardLayout | null {
  const rules = (column[list] ?? []) as ColumnRules[List][];
  const used = new Set(rules.map(({ when }) => JSON.stringify(when)));
  const when = ruleConditions[list].find((item) => !used.has(JSON.stringify(item)));
  if (!when || rules.length >= MAX_COLUMN_RULES) return null;
  const to =
    list === "finishRules"
      ? (column.whenFinished ?? layout.landing.pending_approval)
      : layout.landing.needs_input;
  return setRules(layout, column.id, list, [...rules, { when, to } as ColumnRules[List]]);
}

/** Moves a rule before the one above it, so it is checked first. */
export function raiseRule<Rule>(rules: readonly Rule[], index: number): Rule[] {
  const next = [...rules];
  next.splice(index - 1, 0, ...next.splice(index, 1));
  return next;
}

/** Removes a column with the buttons and rules that lead to it. */
export function removeColumn(layout: BoardLayout, id: string): BoardLayout {
  let next = layout;
  for (const item of layout.columns)
    for (const list of ["finishRules", "needsInputRules"] as const) {
      const rules = item[list];
      if (rules?.some(({ to }) => to === id))
        next = setRules(next, item.id, list, rules.filter(({ to }) => to !== id) as never);
    }
  return {
    ...next,
    columns: tidyStacks(
      next.columns
        .filter((item) => item.id !== id)
        .map((item) => ({
          ...item,
          whenFinished: item.whenFinished === id ? null : item.whenFinished,
          buttons: item.buttons.filter(({ to }) => to !== id),
        })),
    ),
  };
}

/** Adds a button that does what its column does, or null when there is no room or no column. */
export function addButton(layout: BoardLayout, column: BoardColumn): BoardColumn["buttons"] | null {
  if (column.buttons.length >= MAX_COLUMN_BUTTONS) return null;
  const used = new Set([column.id, ...column.buttons.map(({ to }) => to)]);
  const target =
    layout.columns.find(({ id }) => !used.has(id)) ??
    layout.columns.find(({ id }) => id !== column.id);
  return target
    ? [...column.buttons, { label: null, action: target.arrival.action, to: target.id }]
    : null;
}

/** The columns a button in `from` can send cards to. */
export const buttonTargets = (layout: BoardLayout, from: BoardColumn, action: ButtonAction) =>
  layout.columns.filter((to) => canSend(from, action, to));

/** Changes what a button does. Its column stays if it can, or becomes the usual one. */
export function changeAction(
  layout: BoardLayout,
  from: BoardColumn,
  button: ColumnButton,
  action: ButtonAction,
): ColumnButton {
  const targets = buttonTargets(layout, from, action);
  const { landing } = layout;
  const usual = { merge: from.id, finish: landing.done, run: landing.queued, stop: landing.draft };
  const to =
    targets.find(({ id }) => id === button.to) ??
    targets.find(({ id }) => action !== "none" && id === usual[action]) ??
    targets[0];
  return { ...button, action, to: to?.id ?? button.to };
}

/** Makes one button the column's main one. The first needs no mark. */
export const chooseMainButton = (
  buttons: BoardColumn["buttons"],
  index: number,
): BoardColumn["buttons"] =>
  buttons.map(({ label, action, to }, position) => ({
    label,
    action,
    to,
    ...(position === index && index > 0 && { main: true }),
  }));

/** Moves a button without changing which action is highlighted or has the shortcut. */
export function moveButton(column: BoardColumn, from: number, to: number): BoardColumn["buttons"] {
  const { buttons } = column;
  if (from === to || !buttons[from] || !buttons[to]) return buttons;
  const main = mainButton(column)!;
  const next = [...buttons];
  next.splice(to, 0, ...next.splice(from, 1));
  return chooseMainButton(next, next.indexOf(main));
}

export interface DraftReview {
  errors: LayoutIssue[];
  warnings: LayoutIssue[];
  /** Removed columns that still have cards, with how many. */
  removed: { column: BoardColumn; count: number }[];
  counts: ReadonlyMap<string, number>;
}

/** Everything the editor shows about a draft. `tasks` are the cards on the saved board. */
export function reviewDraft(
  saved: BoardLayout,
  draft: BoardDraft,
  tasks: readonly Pick<Task, "id" | "status" | "placement">[],
  others: readonly Workflow[] = [],
): DraftReview {
  const savedCounts = new Map<string, number>();
  for (const task of tasks) {
    const { id } = resolveColumn(saved, task);
    savedCounts.set(id, (savedCounts.get(id) ?? 0) + 1);
  }
  const removed = saved.columns.flatMap((column) => {
    const count = savedCounts.get(column.id);
    return count && !findColumn(draft.layout, column.id) ? [{ column, count }] : [];
  });
  const { errors, warnings } = checkLayout(draft.layout);
  const cards = relocateCards(saved, draft.layout, new Map(Object.entries(draft.moves)), tasks);
  const counts = new Map<string, number>();
  for (const { to } of cards.cards) counts.set(to.id, (counts.get(to.id) ?? 0) + 1);
  return {
    errors: [...errors, ...checkSharedNames(draft.layout, others), ...cards.errors],
    warnings,
    removed,
    counts,
  };
}
