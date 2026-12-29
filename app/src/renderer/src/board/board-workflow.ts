import type { BoardColumn, BoardLayout, FinishRule, NeedsInputRule } from "#schema";

import {
  buttonLabel,
  conditionClause,
  conditionLabels,
  findColumn,
  keepsRunningCards,
  landingColumnId,
  mainButton,
  needsInputColumnIds,
} from "../../../shared/board-layout";

export interface WorkflowRoute {
  from: string;
  to: string;
  label: string;
  /** A label that fits on the map, when `label` is a sentence. */
  short?: string;
  kind: "automatic" | "manual";
}

/** The configured card buttons and the usual status changes of a run. */
export function workflowRoutes(layout: BoardLayout): WorkflowRoute[] {
  const { landing } = layout;
  return layout.columns.flatMap((column) => {
    const from = column.id;
    const routes: WorkflowRoute[] = [];
    const add = (to: string, label: string, kind: WorkflowRoute["kind"], short?: string) => {
      if (findColumn(layout, to)) routes.push({ from, to, label, kind, ...(short && { short }) });
    };
    const addRules = (event: string, rules: readonly (FinishRule | NeedsInputRule)[] = []) => {
      for (const { when, to } of rules) {
        add(to, `${event}: ${conditionClause(when)}`, "automatic", conditionLabels(when).short);
      }
      return rules.length > 0;
    };
    if (from === landing.queued)
      add(landingColumnId(layout, column, "working"), "Agent starts", "automatic");
    if (from === landing.working || keepsRunningCards(layout, column)) {
      const finished = landingColumnId(layout, column, "pending_approval");
      if (addRules("Agent finishes", column.finishRules))
        add(finished, "Agent finishes: anything else", "automatic", "Otherwise");
      else add(finished, "Agent finishes", "automatic");
      const waiting = landingColumnId(layout, column, "needs_input");
      if (
        addRules("Agent needs input", from === landing.working ? column.needsInputRules : undefined)
      )
        add(waiting, "Agent needs input: anything else", "automatic", "Needs input");
      else add(waiting, "Agent needs input", "automatic");
    }
    if (needsInputColumnIds(layout).includes(from))
      add(landingColumnId(layout, column, "queued"), "Reply", "manual");
    // The main button comes first, since the map follows a column's first route.
    const main = mainButton(column);
    const buttons = main ? [main, ...column.buttons.filter((button) => button !== main)] : [];
    for (const button of buttons) add(button.to, buttonLabel(layout, button), "manual");
    return routes;
  });
}

/** Follow the forward flow from Drafts, with the input detour beneath Working. */
export function workflowColumns(
  layout: BoardLayout,
  routes: readonly WorkflowRoute[],
): { main: BoardColumn[]; input: BoardColumn | undefined } {
  const { columns, landing } = layout;
  const working = findColumn(layout, landing.working);
  const input =
    working &&
    ![
      landing.draft,
      landing.queued,
      landing.working,
      landing.pending_approval,
      landing.done,
    ].includes(landing.needs_input) &&
    landingColumnId(layout, working, "pending_approval") !== landing.needs_input
      ? findColumn(layout, landing.needs_input)
      : undefined;
  const done = findColumn(layout, landing.done);
  const seen = new Set([input?.id, done?.id]);
  const main: BoardColumn[] = [];
  for (const start of [findColumn(layout, landing.draft), ...columns]) {
    let current = start;
    while (current && !seen.has(current.id)) {
      const id = current.id;
      seen.add(id);
      main.push(current);
      const next = routes.find(({ from, to }) => from === id && !seen.has(to));
      current = next && findColumn(layout, next.to);
    }
  }
  if (done) main.push(done);
  return { main, input };
}
