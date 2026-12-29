import type { BoardLayout, FinishRule, NeedsInputRule } from "#schema";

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
    // List the main button first when showing the column's routes.
    const main = mainButton(column);
    const buttons = main ? [main, ...column.buttons.filter((button) => button !== main)] : [];
    for (const button of buttons) add(button.to, buttonLabel(layout, button), "manual");
    return routes;
  });
}
