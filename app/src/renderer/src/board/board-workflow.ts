import type { BoardColumn, BoardLayout } from "#schema";

import {
  buttonLabel,
  findColumn,
  keepsRunningCards,
  landingColumnId,
  mainButton,
} from "../../../shared/board-layout";

export interface WorkflowRoute {
  from: string;
  to: string;
  label: string;
  kind: "automatic" | "manual";
}

/** The configured card buttons and the usual status changes of a run. */
export function workflowRoutes(layout: BoardLayout): WorkflowRoute[] {
  const { landing } = layout;
  return layout.columns.flatMap((column) => {
    const from = column.id;
    const routes: WorkflowRoute[] = [];
    const add = (to: string, label: string, kind: WorkflowRoute["kind"]) => {
      if (findColumn(layout, to)) routes.push({ from, to, label, kind });
    };
    if (from === landing.queued)
      add(landingColumnId(layout, column, "working"), "Agent starts", "automatic");
    if (from === landing.working || keepsRunningCards(layout, column)) {
      add(landingColumnId(layout, column, "pending_approval"), "Agent finishes", "automatic");
      add(landingColumnId(layout, column, "needs_input"), "Agent needs input", "automatic");
    }
    if (from === landing.needs_input)
      add(landingColumnId(layout, column, "queued"), "Reply", "manual");
    // The main button comes first, since the map follows a column's first route.
    const main = mainButton(column);
    const buttons = main ? [main, ...column.buttons.filter((button) => button !== main)] : [];
    for (const button of buttons) {
      const label = buttonLabel(layout, button);
      const withChanges = buttonLabel(layout, button, true);
      add(button.to, label === withChanges ? label : `${label} / ${withChanges}`, "manual");
    }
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
