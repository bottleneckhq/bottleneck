import {
  BOARD_COLUMN_IDS,
  MAX_COLUMN_BUTTONS,
  boardLayoutSchema,
  type BoardColumn,
  type BoardLayout,
  type ButtonAction,
  type ColumnButton,
  type FinishCondition,
  type FinishRule,
  type NeedsInputCondition,
  type NeedsInputRule,
  type Task,
  type TaskNeedsInputReason,
  type TaskStatus,
} from "#schema";

/** App settings. Only the board service writes them, so an unchecked layout is never saved. */
export const boardLayoutKey = "board.layout";
export const previousBoardLayoutKey = "board.previousLayout";

const column = (
  fields: Pick<BoardColumn, "id" | "name" | "tone"> & Partial<BoardColumn>,
): BoardColumn => ({
  show: "always",
  stacked: false,
  arrival: { action: "none" },
  whenFinished: null,
  buttons: [],
  ...fields,
});

const run = (instructions = ""): BoardColumn["arrival"] => ({ action: "run", instructions });

const ids = BOARD_COLUMN_IDS;

/** The board before it is customized. */
export const standardLayout: BoardLayout = {
  columns: [
    column({
      id: ids.drafts,
      name: "Drafts",
      tone: "draft",
      arrival: { action: "stop" },
      buttons: [{ label: null, action: "run", to: ids.queued }],
    }),
    column({
      id: ids.queued,
      name: "Queued",
      tone: "queued",
      show: "withCards",
      stacked: true,
      stackUnder: "next",
      arrival: run(),
    }),
    column({ id: ids.working, name: "Working", tone: "working", arrival: run() }),
    column({
      id: ids.needsInput,
      name: "Needs input",
      tone: "needs_input",
      buttons: [{ label: "Retry", action: "run", to: ids.queued }],
    }),
    column({
      id: ids.review,
      name: "Review",
      tone: "pending_approval",
      // Merged work stays here to be verified before it is marked done.
      buttons: [
        { label: null, action: "merge", to: ids.review },
        { label: null, action: "finish", to: ids.done },
      ],
    }),
    column({ id: ids.done, name: "Done", tone: "done", arrival: { action: "finish" } }),
  ],
  landing: {
    draft: ids.drafts,
    queued: ids.queued,
    working: ids.working,
    needs_input: ids.needsInput,
    pending_approval: ids.review,
    done: ids.done,
  },
};

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Gives buttons saved before they had an action the one they took from their column. Finishing
 * merged unmerged changes then, so such a button becomes two where there is room: one that merges
 * and leaves the card in place, and one that marks it done.
 */
export function upgradeLayout(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value["columns"])) return value;
  const columns = value["columns"] as unknown[];
  const arrivalOf = (id: unknown) => {
    const found = columns.find((item) => isRecord(item) && item["id"] === id);
    const arrival = isRecord(found) ? found["arrival"] : null;
    return isRecord(arrival) ? arrival["action"] : undefined;
  };
  const isOld = (button: unknown): button is Json => isRecord(button) && !("action" in button);
  const upgraded = columns.map((item) => {
    if (!isRecord(item) || !Array.isArray(item["buttons"])) return item;
    const old = item["buttons"] as unknown[];
    if (!old.some(isOld)) return item;
    let room = arrivalOf(item["id"]) !== "finish" && old.length < MAX_COLUMN_BUTTONS;
    const buttons = old.flatMap((button) => {
      if (!isOld(button)) return [button];
      const action = arrivalOf(button["to"]) ?? "none";
      if (action !== "finish" || !room) return [{ ...button, action }];
      room = false;
      const { main, label, ...rest } = button;
      const merges = typeof label === "string" && /merge/i.test(label);
      return [
        {
          label: merges ? label : null,
          action: "merge",
          to: item["id"],
          ...(main !== undefined && { main }),
        },
        { ...rest, label: merges ? null : label, action },
      ];
    });
    return { ...item, buttons };
  });
  return { ...value, columns: upgraded };
}

/** Falls back to the standard board, saying why, when the saved layout can't be used. */
export function readLayout(value: unknown): { layout: BoardLayout; problem: string | null } {
  if (value === undefined || value === null) return { layout: standardLayout, problem: null };
  const parsed = boardLayoutSchema.safeParse(upgradeLayout(value));
  const known = parsed.success ? new Set(parsed.data.columns.map(({ id }) => id)) : null;
  if (
    !parsed.success ||
    known?.size !== parsed.data.columns.length ||
    Object.values(parsed.data.landing).some((id) => !known.has(id))
  )
    return {
      layout: standardLayout,
      problem:
        "Your saved board columns can't be read, so the standard board is shown. Edit the board to replace them.",
    };
  return { layout: parsed.data, problem: null };
}

export const findColumn = (layout: BoardLayout, id: string | null) =>
  layout.columns.find((item) => item.id === id);

/** Whether a column holds done cards. */
export const finishes = (item: BoardColumn | undefined) => item?.arrival.action === "finish";

/** The column a card is in. */
export function resolveColumn(
  layout: BoardLayout,
  task: Pick<Task, "status" | "placement">,
): BoardColumn {
  const chosen =
    task.placement?.status === task.status
      ? findColumn(layout, task.placement.columnId)
      : undefined;
  // Workflows can disagree on whether a column finishes tasks, and its project can change workflow.
  const placed = chosen && finishes(chosen) === (task.status === "done") ? chosen : undefined;
  return placed ?? findColumn(layout, layout.landing[task.status]) ?? layout.columns[0]!;
}

/** Records a card's column, or nothing when it is where its status already puts it. */
export function placeTask<T extends Task>(layout: BoardLayout, task: T, columnId: string): T {
  const next = { ...task };
  if (layout.landing[task.status] === columnId) delete next.placement;
  else next.placement = { columnId, status: task.status };
  return next;
}

/**
 * Whether a card stays here while the agent this column started works on it. The columns the board
 * uses for queued and working cards pass it along instead.
 */
export const keepsRunningCards = (layout: BoardLayout, item: BoardColumn) =>
  item.arrival.action === "run" &&
  item.id !== layout.landing.queued &&
  item.id !== layout.landing.working;

/** What an agent left behind when it finished, for the rules that check it. */
export interface TurnOutcome {
  /** The task's worktrees have changes to merge. */
  unmerged: boolean;
  /**
   * The project folder has uncommitted changes. Null for a task with a worktree, or when the folder
   * can't be read.
   */
  folderChanged: boolean | null;
}

/** Why a task's agent stopped. Without the details a rule checks, the rule doesn't match. */
export interface StopDetails {
  reason?: TaskNeedsInputReason | null;
  outcome?: TurnOutcome | undefined;
}

/** Where a card goes when its agent finishes and no rule matches. */
const finishedColumnId = (layout: BoardLayout, item: BoardColumn) =>
  item.whenFinished ?? layout.landing.pending_approval;

/** The rules for cards that need input, whichever column they are in. */
const needsInputRules = (layout: BoardLayout): readonly NeedsInputRule[] =>
  findColumn(layout, layout.landing.working)?.needsInputRules ?? [];

/** Where a card in `from` goes when its task's status changes. */
export function landingColumnId(
  layout: BoardLayout,
  from: BoardColumn,
  status: TaskStatus,
  { reason, outcome }: StopDetails = {},
): string {
  const exists = ({ to }: { to: string }) => findColumn(layout, to) !== undefined;
  if (status === "pending_approval") {
    const matches = ({ when }: FinishRule) =>
      outcome !== undefined &&
      (when.kind === "merge"
        ? when.unmerged === outcome.unmerged
        : when.changed === outcome.folderChanged);
    const rule = from.finishRules?.find((item) => matches(item) && exists(item));
    return rule?.to ?? finishedColumnId(layout, from);
  }
  if (
    (status === "queued" || status === "working" || status === "needs_input") &&
    keepsRunningCards(layout, from)
  )
    return from.id;
  if (status === "needs_input") {
    const rule = needsInputRules(layout).find(
      (item) => item.when.reason === reason && exists(item),
    );
    if (rule) return rule.to;
  }
  return layout.landing[status];
}

/** Whether every card this rule matches is already taken by an earlier one. */
function isCovered(rules: readonly (FinishRule | NeedsInputRule)[], index: number): boolean {
  const { when } = rules[index]!;
  return rules.slice(0, index).some(
    ({ when: earlier }) =>
      JSON.stringify(earlier) === JSON.stringify(when) ||
      // Only tasks without a worktree check the folder, and those never have anything to merge.
      (when.kind === "folder" && earlier.kind === "merge" && !earlier.unmerged),
  );
}

/** Every column a card can go to when its agent finishes in `item`. */
export function finishColumnIds(layout: BoardLayout, item: BoardColumn): string[] {
  const rules = item.finishRules ?? [];
  const next = rules.filter((_, index) => !isCovered(rules, index)).map(({ to }) => to);
  const checksMerge = (unmerged: boolean) =>
    rules.some(({ when }) => when.kind === "merge" && when.unmerged === unmerged);
  if (!checksMerge(true) || !checksMerge(false)) next.push(finishedColumnId(layout, item));
  // Cards that can't be finished without losing work wait there instead.
  if (next.some((id) => finishes(findColumn(layout, id))))
    next.push(layout.landing.pending_approval);
  return [...new Set(next)];
}

/** Every column where cards wait for the user's input. */
export const needsInputColumnIds = (layout: BoardLayout): string[] => [
  ...new Set([...needsInputRules(layout).map(({ to }) => to), layout.landing.needs_input]),
];

/** What a rule checks, and a short form that fits on the workflow map. */
export function conditionLabels(when: FinishCondition | NeedsInputCondition): {
  label: string;
  short: string;
} {
  switch (when.kind) {
    case "merge":
      return when.unmerged
        ? { label: "Has changes to merge", short: "To merge" }
        : { label: "Nothing to merge", short: "No merge" };
    case "folder":
      return when.changed
        ? { label: "Project folder has changes", short: "Folder changed" }
        : { label: "Project folder has no changes", short: "Folder clean" };
    case "reason":
      return reasonLabels[when.reason];
  }
}

/** What a rule checks, for use inside a sentence. */
export function conditionClause(when: FinishCondition | NeedsInputCondition): string {
  const { label } = conditionLabels(when);
  return label.charAt(0).toLowerCase() + label.slice(1);
}

const reasonLabels: Record<TaskNeedsInputReason, { label: string; short: string }> = {
  question: { label: "Asks a question or fails", short: "Question" },
  permission: { label: "Needs permission", short: "Permission" },
  auth: { label: "Needs you to sign in", short: "Sign in" },
  budget: { label: "Reaches its budget", short: "Budget" },
};

/** What a button says: its own label, or one that names what it does. */
export function buttonLabel(layout: BoardLayout, button: ColumnButton): string {
  if (button.label) return button.label;
  if (button.action === "merge") return "Merge";
  if (button.action === "finish") return "Done";
  const target = findColumn(layout, button.to);
  if (!target) return "Move";
  if (button.action === "run" && !keepsRunningCards(layout, target)) return "Queue";
  return target.name;
}

/**
 * Whether a button in `from` with this action can send cards to `to`. Only done cards belong in a
 * column that finishes tasks, and only a merge can leave its card where it is.
 */
export function canSend(from: BoardColumn, action: ButtonAction, to: BoardColumn): boolean {
  if (action === "merge") return true;
  if (from.id === to.id) return false;
  const finishes = to.arrival.action === "finish";
  if (action === "finish") return finishes;
  return !finishes || (action === "none" && from.arrival.action === "finish");
}

/** The button that is highlighted and pressed with ⌘⇧↵: the one the user chose, or the first. */
export const mainButton = ({ buttons }: Pick<BoardColumn, "buttons">) =>
  buttons.find(({ main }) => main) ?? buttons[0];

/** What a button in the column `from` does. */
export function describeButton(layout: BoardLayout, from: string, button: ColumnButton): string {
  const target = findColumn(layout, button.to);
  if (!target) return "Its column isn't on the board.";
  switch (button.action) {
    case "merge": {
      const then =
        target.arrival.action === "finish"
          ? `marks it done in ${quote(target.name)}`
          : target.id === from
            ? "leaves it in this column"
            : `moves it to ${quote(target.name)}${target.arrival.action === "run" ? " without starting an agent" : ""}`;
      return `Merges the task's work after you approve it, then ${then}. If there are conflicts, you can have the agent resolve them.`;
    }
    case "finish":
      return `Marks the task done in ${quote(target.name)} without merging. If it has unmerged changes, you are asked before they are deleted.`;
    case "run":
      if (target.arrival.action !== "run")
        return `Queues the task's agent. The task waits in ${quote(target.name)} until it starts.`;
      return target.arrival.instructions.trim()
        ? `Runs the agent with the instructions from ${quote(target.name)}. A task that has never run uses its own prompt.`
        : "Runs the agent on the task's prompt, or runs its last attempt again.";
    case "stop":
      return `Stops the agent, turns the task back into a draft, and moves it to ${quote(target.name)}.`;
    case "none":
      return `Moves the task to ${quote(target.name)}. No agent starts or stops.`;
  }
}

/** How a column appears on the board for the cards in view. */
export function columnVisibility(show: BoardColumn["show"], cardCount: number) {
  if (show === "never" || (show === "withCards" && cardCount === 0)) return "absent";
  if (show === "hidden" || (show === "collapsedWhenEmpty" && cardCount === 0)) return "collapsed";
  return "full";
}

export type StackSide = "previous" | "next";

/** Which neighbor a column is stacked below, or null when it has its own place. */
export const stackSide = (item: BoardColumn): StackSide | null =>
  item.stacked ? (item.stackUnder ?? "previous") : null;

export function withStackSide(item: BoardColumn, side: StackSide | null): BoardColumn {
  const next = { ...item, stacked: side !== null };
  delete next.stackUnder;
  return side === "next" ? { ...next, stackUnder: side } : next;
}

/** Gives columns their own place when there is nothing for them to be stacked below. */
export function tidyStacks(columns: readonly BoardColumn[]): BoardColumn[] {
  return columns.map((item, index) => {
    const side = stackSide(item);
    const above = columns[side === "next" ? index + 1 : index - 1];
    // Of two columns stacked below each other, the second is on top.
    const onTop = side === "previous" && above && stackSide(above) === "next";
    return side && (!above || onTop) ? withStackSide(item, null) : item;
  });
}

/** Columns that share one place on the board, in the layout's order. */
function columnGroups(columns: readonly BoardColumn[]): BoardColumn[][] {
  const groups: BoardColumn[][] = [];
  for (const item of columns) {
    const last = groups.at(-1);
    if (last && (stackSide(item) === "previous" || stackSide(last.at(-1)!) === "next"))
      last.push(item);
    else groups.push([item]);
  }
  return groups;
}

/** Columns that share one place on the board, top to bottom. */
export function columnStacks(columns: readonly BoardColumn[]): BoardColumn[][] {
  return columnGroups(columns).map((group) => {
    const top = group.findIndex((item) => stackSide(item) !== "next");
    // The columns before the top one are each stacked below the next, so the nearest comes first.
    return top < 1
      ? group
      : [group[top]!, ...group.slice(0, top).reverse(), ...group.slice(top + 1)];
  });
}

export interface LayoutIssue {
  message: string;
  /** The column to fix; null for the board's own settings. */
  columnId: string | null;
}

export interface LayoutCheck {
  /** Problems that would strand cards or run agents in a loop. They block saving. */
  errors: LayoutIssue[];
  /** Unusual choices that still work. */
  warnings: LayoutIssue[];
}

export const landingLabels: Record<TaskStatus, string> = {
  draft: "New and stopped cards",
  queued: "Cards waiting for an agent",
  working: "Cards an agent is working on",
  needs_input: "Cards that need your input",
  pending_approval: "Cards whose agent finished",
  done: "Done cards",
};
const landingStatuses = Object.keys(landingLabels) as TaskStatus[];

/** Every column a card can reach from `item` in one step, by a button or by itself. */
function nextColumnIds(layout: BoardLayout, item: BoardColumn): string[] {
  const { landing } = layout;
  const next = item.buttons.map(({ to }) => to);
  const keeps = keepsRunningCards(layout, item);
  if (item.buttons.some(({ action }) => action === "run")) next.push(landing.queued);
  if (item.arrival.action === "run" && !keeps) next.push(landing.queued);
  if (item.id === landing.queued) next.push(landing.working);
  if (keeps || item.id === landing.working) next.push(...finishColumnIds(layout, item));
  // A reply or retry queues the task again.
  if (needsInputColumnIds(layout).includes(item.id) && !keeps) next.push(landing.queued);
  return next;
}

/** Follows cards that move without the user, and returns the first loop as column names. */
function automaticLoop(layout: BoardLayout): BoardColumn[] | null {
  const working = findColumn(layout, layout.landing.working);
  if (!working) return null;
  const checked = new Set<BoardColumn>();
  const follow = (current: BoardColumn | undefined, path: BoardColumn[]): BoardColumn[] | null => {
    if (current?.arrival.action !== "run" || checked.has(current)) return null;
    const repeat = path.indexOf(current);
    if (repeat >= 0) return [...path.slice(repeat), current];
    const home: BoardColumn = keepsRunningCards(layout, current) ? current : working;
    for (const nextId of finishColumnIds(layout, home)) {
      // A card that is already there hasn't arrived, so nothing starts.
      if (nextId === home.id) continue;
      const loop = follow(findColumn(layout, nextId), [...path, current]);
      if (loop) return loop;
    }
    checked.add(current);
    return null;
  };
  for (const start of layout.columns) {
    const loop = follow(start, []);
    if (loop) return loop;
  }
  return null;
}

const list = (names: string[]) => new Intl.ListFormat("en").format(names);
const quote = (name: string) => `“${name}”`;

export function checkLayout(layout: BoardLayout): LayoutCheck {
  const errors: LayoutIssue[] = [];
  const warnings: LayoutIssue[] = [];
  const { columns, landing } = layout;
  const fail = (columnId: string | null, message: string) => errors.push({ columnId, message });
  const warn = (columnId: string | null, message: string) => warnings.push({ columnId, message });
  const isFinish = (id: string | null) => finishes(findColumn(layout, id));

  const parsed = boardLayoutSchema.safeParse(layout);
  const names = new Set<string>();
  const seen = new Set<string>();
  for (const item of columns) {
    const name = item.name.trim();
    if (!name) fail(item.id, "Name this column.");
    else if (names.has(name.toLocaleLowerCase()))
      fail(item.id, `Two columns are named ${quote(name)}. Rename one.`);
    names.add(name.toLocaleLowerCase());
    if (seen.has(item.id)) fail(item.id, "Two columns have the same ID.");
    seen.add(item.id);
  }

  /** The rules a column uses. Others are kept, but do nothing. */
  const rulesOf = (item: BoardColumn) => ({
    finish: item.finishRules ?? [],
    needsInput: item.id === landing.working ? (item.needsInputRules ?? []) : [],
  });
  let dangling = false;
  for (const status of landingStatuses)
    if (!findColumn(layout, landing[status])) {
      dangling = true;
      fail(null, `Choose a column for: ${landingLabels[status].toLocaleLowerCase()}.`);
    }
  for (const item of columns) {
    const { finish, needsInput } = rulesOf(item);
    if (
      [...finish, ...needsInput].some(({ to }) => !findColumn(layout, to)) ||
      (item.whenFinished && !findColumn(layout, item.whenFinished)) ||
      item.buttons.some(({ to }) => !findColumn(layout, to))
    ) {
      dangling = true;
      fail(item.id, `${quote(item.name)} sends cards to a column that isn't on the board.`);
    }
    for (const button of item.buttons) {
      const to = findColumn(layout, button.to);
      if (!to || canSend(item, button.action, to)) continue;
      const name = `The ${quote(buttonLabel(layout, button))} button in ${quote(item.name)}`;
      fail(
        item.id,
        to === item
          ? `${name} goes to its own column.`
          : button.action === "finish"
            ? `${name} marks tasks done, but ${quote(to.name)} isn't a column for done tasks.`
            : `${name} goes to ${quote(to.name)}, which is only for done tasks. Set the button to “Mark done” or choose another column.`,
      );
    }
  }
  if (!columns.some(({ arrival }) => arrival.action === "run"))
    fail(null, "No column runs an agent. Set one to “Run agent” when a card arrives.");
  if (!columns.some(({ arrival }) => arrival.action === "finish"))
    fail(null, "No column finishes tasks. Set one to “Mark done” when a card arrives.");

  // The remaining rules follow cards between columns, so every column must exist first.
  if (!dangling) {
    if (!isFinish(landing.done)) fail(null, "Done cards must go to a column that finishes tasks.");
    for (const status of landingStatuses)
      if (status !== "done" && isFinish(landing[status]))
        fail(
          null,
          status === "pending_approval"
            ? `${landingLabels[status]} need a default column that isn't ${quote(findColumn(layout, landing[status])!.name)}, because ones with unmerged changes wait there for you. A column that runs agents can still send the rest to ${quote(findColumn(layout, landing[status])!.name)}.`
            : `${landingLabels[status]} can't go to ${quote(findColumn(layout, landing[status])!.name)}, which is only for done tasks.`,
        );
    for (const item of columns) {
      const { finish, needsInput } = rulesOf(item);
      const stopped = needsInput.find(({ to }) => isFinish(to));
      if (stopped)
        fail(
          item.id,
          `Cards that need your input can't go to ${quote(findColumn(layout, stopped.to)!.name)}, which is only for done tasks.`,
        );
      for (const rules of [finish, needsInput])
        rules.forEach(({ when }, index) => {
          if (isCovered(rules, index))
            warn(
              item.id,
              `The rule ${quote(conditionLabels(when).label)} in ${quote(item.name)} never applies, because a rule above it already covers those cards.`,
            );
        });
      if (item.arrival.action === "finish") continue;
      // Cards that can never get to a column that finishes them are stuck.
      const reached = new Set([item.id]);
      for (const id of reached)
        for (const next of nextColumnIds(layout, findColumn(layout, id)!)) reached.add(next);
      if (![...reached].some(isFinish))
        fail(
          item.id,
          reached.size === 1
            ? `Cards in ${quote(item.name)} are stuck. Add a button that moves them on.`
            : `Cards in ${quote(item.name)} can never be finished. Add a button that leads to a column that finishes tasks.`,
        );
      else if (
        item.buttons.length > 0 &&
        nextColumnIds(layout, {
          ...item,
          buttons: item.buttons.filter(({ action }) => action !== "merge"),
        }).length === 0
      )
        warn(
          item.id,
          `Tasks in ${quote(item.name)} with nothing to merge have no button that moves them on.`,
        );
    }

    const loop = automaticLoop(layout);
    if (loop)
      fail(
        loop[0]!.id,
        `Agents would run forever: ${loop.map(({ name }) => name).join(" → ")}. Send finished cards to a column that waits for you.`,
      );

    const automatic = new Set(
      columns
        .filter((item) => item.id === landing.working || keepsRunningCards(layout, item))
        .flatMap((item) => finishColumnIds(layout, item).filter((id) => id !== item.id)),
    );
    for (const item of columns)
      if (
        automatic.has(item.id) &&
        item.arrival.action === "run" &&
        !item.arrival.instructions.trim()
      )
        fail(
          item.id,
          `${quote(item.name)} runs an agent on work another agent finished. Tell it what to do.`,
        );

    // Order is the user's choice, so these only warn.
    const position = new Map(
      columnStacks(columns).flatMap((stack, index) => stack.map(({ id }) => [id, index] as const)),
    );
    const before = (a: string, b: string) => position.get(a)! < position.get(b)!;
    const waiting = needsInputColumnIds(layout);
    for (const item of columns) {
      // Answering a question sends a card back to work, so it is meant to go left.
      if (waiting.includes(item.id)) continue;
      const main = mainButton(item);
      if (main && before(main.to, item.id))
        warn(
          item.id,
          `The main button in ${quote(item.name)} moves cards left, to ${quote(findColumn(layout, main.to)!.name)}.`,
        );
      if (item.id === landing.working || keepsRunningCards(layout, item)) {
        for (const finished of finishColumnIds(layout, item))
          if (before(finished, item.id))
            warn(
              item.id,
              `Cards finished in ${quote(item.name)} move left, to ${quote(findColumn(layout, finished)!.name)}.`,
            );
      }
    }
    if (position.get(landing.draft) !== 0)
      warn(landing.draft, "New cards don't start in the first column.");
    if (position.get(landing.done) !== columnStacks(columns).length - 1)
      warn(landing.done, `${quote(findColumn(layout, landing.done)!.name)} isn't the last column.`);
    const ruled = findColumn(layout, landing.working)!.finishRules ?? [];
    for (const id of new Set([
      ...waiting,
      landing.pending_approval,
      ...ruled.map(({ to }) => to),
    ])) {
      const target = findColumn(layout, id)!;
      if (target.show === "hidden" || target.show === "never")
        warn(
          target.id,
          `${quote(target.name)} is hidden, so it is easy to miss cards that are waiting for you.`,
        );
    }
  }
  // Anything the rules above don't name, such as a label that is too long.
  if (!parsed.success && errors.length === 0) {
    const issue = parsed.error.issues[0]!;
    const index = issue.path[0] === "columns" ? Number(issue.path[1]) : NaN;
    const item = columns[index];
    fail(item?.id ?? null, `${item ? `${quote(item.name)}: ` : ""}${issue.message}`);
  }
  return { errors, warnings };
}

/** Orders columns the way cards move through them. Columns stacked together stay together. */
export function arrangeByWorkflow(layout: BoardLayout): BoardLayout {
  const { landing } = layout;
  const stacks = columnGroups(tidyStacks(layout.columns));
  const stackOf = (id: string) => stacks.find((stack) => stack.some((item) => item.id === id));
  const following = (stack: BoardColumn[]) =>
    stack
      .flatMap((item) => {
        const next: (string | undefined)[] = [];
        const isWaiting = needsInputColumnIds(layout).includes(item.id);
        if (!isWaiting)
          // A merge can leave its card in place, so follow the next button that moves it.
          next.push(
            [mainButton(item), ...item.buttons].find((next) => next && next.to !== item.id)?.to,
          );
        if (item.id === landing.queued) next.push(landing.working);
        if (item.id === landing.working) next.push(...needsInputColumnIds(layout));
        if (item.id === landing.working || keepsRunningCards(layout, item))
          next.push(...finishColumnIds(layout, item));
        if (isWaiting) next.push(...finishColumnIds(layout, findColumn(layout, landing.working)!));
        return next;
      })
      .flatMap((id) => (id && stackOf(id)) || []);
  // Reversing the order in which a depth-first walk leaves each stack puts it before what follows.
  const visited = new Set<BoardColumn[]>();
  const left: BoardColumn[][] = [];
  const nextStacks = (stack: BoardColumn[]) => {
    const targets = new Set(following(stack).map(({ id }) => stackOf(id)!));
    // Later branches come out first, so visit them in the opposite of the current order.
    return stacks.filter((item) => targets.has(item)).reverse();
  };
  const visit = (stack: BoardColumn[]) => {
    if (visited.has(stack)) return;
    visited.add(stack);
    nextStacks(stack).forEach(visit);
    left.push(stack);
  };
  // New cards start on the left and done cards end on the right, whatever the buttons say.
  const first = stackOf(landing.draft);
  const last = stackOf(landing.done);
  for (const end of [first, last]) if (end) visited.add(end);
  for (const stack of [...stacks].reverse()) visit(stack);
  const ordered = [...new Set([first, ...left.reverse(), last])].filter(
    (stack) => stack !== undefined,
  );
  return {
    ...layout,
    columns: ordered.flat(),
  };
}

/** What each column does, in plain words. */
export function describeColumn(layout: BoardLayout, item: BoardColumn): string {
  const { landing } = layout;
  const name = (id: string) => quote(findColumn(layout, id)?.name ?? "a missing column");
  const parts: string[] = [];
  const lands = landingStatuses.filter((status) => landing[status] === item.id);
  if (lands.length > 0) {
    const labels = lands.map((status, index) =>
      index === 0 ? landingLabels[status] : landingLabels[status].toLocaleLowerCase(),
    );
    parts.push(`${list(labels)} go here.`);
  }
  if (item.arrival.action === "run")
    parts.push(
      item.arrival.instructions.trim()
        ? "Moving a card here runs its agent with your instructions."
        : "Moving a card here starts its agent.",
    );
  if (item.arrival.action === "finish")
    parts.push("Moving a card here marks it done without merging.");
  if (item.arrival.action === "stop") parts.push("Moving a card here stops its agent.");
  if (keepsRunningCards(layout, item) || item.id === landing.working) {
    const finished = finishedColumnId(layout, item);
    const routes = (rules: readonly (FinishRule | NeedsInputRule)[], otherwise: string) =>
      [
        ...rules.map(({ when, to }) => [conditionClause(when), to] as const),
        ["otherwise", otherwise] as const,
      ]
        .map(([clause, to]) => `${clause} → ${to === item.id ? "stays here" : name(to)}`)
        .join("; ");
    if (item.finishRules?.length)
      parts.push(`When the agent finishes: ${routes(item.finishRules, finished)}.`);
    else
      parts.push(
        finished === item.id
          ? "The card stays here when the agent finishes."
          : `When the agent finishes, the card goes to ${name(finished)}.`,
      );
    if (finishColumnIds(layout, item).some((id) => finishes(findColumn(layout, id))))
      parts.push(`Tasks with unmerged changes wait in ${name(landing.pending_approval)}.`);
    if (item.id === landing.working && item.needsInputRules?.length)
      parts.push(
        `When the agent needs input: ${routes(item.needsInputRules, landing.needs_input)}.`,
      );
  }
  for (const button of item.buttons)
    parts.push(
      button.to === item.id
        ? `The ${buttonLabel(layout, button)} button leaves a card here.`
        : `The ${buttonLabel(layout, button)} button sends a card to ${name(button.to)}.`,
    );
  return parts.join(" ") || "Cards stay here until you move them.";
}

/**
 * The column each card is in after `next` replaces `current`. Cards never move because rules
 * changed, only because their column was removed, and then to the column in `moves`.
 */
export function relocateCards<T extends Pick<Task, "id" | "status" | "placement">>(
  current: BoardLayout,
  next: BoardLayout,
  moves: ReadonlyMap<string, string>,
  tasks: readonly T[],
): { cards: { task: T; from: BoardColumn; to: BoardColumn }[]; errors: LayoutIssue[] } {
  const errors = new Map<string, LayoutIssue>();
  const cards = tasks.flatMap((task) => {
    const from = resolveColumn(current, task);
    const kept = findColumn(next, from.id);
    const to = kept ?? findColumn(next, moves.get(from.id) ?? null);
    if (!to) {
      errors.set(from.id, {
        columnId: null,
        message: `Choose where the cards in ${quote(from.name)} go.`,
      });
      return [];
    }
    // A finished task belongs in a column that finishes tasks, and no other task does.
    const matches = (item: BoardColumn) =>
      (task.status === "done") === (item.arrival.action === "finish");
    if (!matches(to) && (!kept || matches(from)))
      errors.set(`${from.id}:${to.id}`, {
        columnId: kept ? to.id : null,
        message:
          task.status === "done"
            ? `${quote(from.name)} has done cards, which need a column that finishes tasks.`
            : `${quote(from.name)} has unfinished cards, which can't be in a column that finishes tasks.`,
      });
    return [{ task, from, to }];
  });
  return { cards, errors: [...errors.values()] };
}

export interface LayoutPreset {
  id: "standard" | "backlog" | "separateMerges" | "agentReview";
  name: string;
  description: string;
}

export const layoutPresets: readonly LayoutPreset[] = [
  { id: "standard", name: "Standard", description: "The board Bottleneck starts with." },
  {
    id: "backlog",
    name: "With backlog",
    description: "Keep ideas in Backlog, and queue the ones in Ready.",
  },
  {
    id: "separateMerges",
    name: "Separate merges",
    description: "Finished tasks with changes to merge get their own column.",
  },
  {
    id: "agentReview",
    name: "Agent review before yours",
    description: "Each agent checks its own work once before you see it.",
  },
];

export const agentReviewInstructions =
  "Review the changes you made for this task. Look for bugs, missing cases, and anything the task asked for that isn't done. Fix what you find, run the relevant checks, and summarize what you changed.";

export function presetLayout(preset: LayoutPreset["id"], newId: () => string): BoardLayout {
  const { columns, landing } = standardLayout;
  if (preset === "backlog") {
    const backlog = newId();
    return {
      columns: [
        column({
          id: backlog,
          name: "Backlog",
          tone: "queued",
          arrival: { action: "stop" },
          buttons: [{ label: null, action: "stop", to: ids.drafts }],
        }),
        ...columns.map((item) => (item.id === ids.drafts ? { ...item, name: "Ready" } : item)),
      ],
      landing: { ...landing, draft: backlog },
    };
  }
  if (preset === "separateMerges") {
    const merges = newId();
    return {
      columns: columns.flatMap((item) => {
        if (item.id === ids.working)
          return [
            { ...item, finishRules: [{ when: { kind: "merge", unmerged: true }, to: merges }] },
          ];
        if (item.id !== ids.review) return [item];
        return [
          column({
            id: merges,
            name: "Ready to merge",
            tone: "pending_approval",
            buttons: [
              { label: null, action: "merge", to: ids.review },
              { label: null, action: "finish", to: ids.done },
            ],
          }),
          item,
        ];
      }),
      landing,
    };
  }
  if (preset === "agentReview") {
    const review = newId();
    return {
      columns: columns.flatMap((item) => {
        if (item.id === ids.working) return [{ ...item, whenFinished: review }];
        if (item.id !== ids.review) return [item];
        return [
          column({
            id: review,
            name: "Agent review",
            tone: "working",
            arrival: run(agentReviewInstructions),
            whenFinished: ids.review,
            buttons: [{ label: "Skip", action: "none", to: ids.review }],
          }),
          item,
        ];
      }),
      landing,
    };
  }
  return standardLayout;
}
