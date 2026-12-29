import {
  BOARD_COLUMN_IDS as ids,
  uuidv7,
  type BoardLayout,
  type ButtonAction,
  type TaskStatus,
} from "#schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import {
  checkLayout,
  findColumn,
  presetLayout,
  standardLayout,
} from "../../../shared/board-layout";
import {
  addButton,
  addColumn,
  changeAction,
  draftFromPreset,
  moveColumn,
  removeColumn,
  reviewDraft,
  updateColumn,
} from "./board-draft";
import { workflowColumns, workflowRoutes } from "./board-workflow";
import { BoardEditor } from "./BoardEditor";

const names = (layout: BoardLayout) => layout.columns.map(({ name }) => name);
const card = (status: TaskStatus) => ({ id: uuidv7(), status });

describe("changing a draft", () => {
  test("a new column goes after the chosen one and already works", () => {
    const added = addColumn(standardLayout, ids.review)!;
    expect(names(added.layout)).toEqual([
      "Drafts",
      "Working",
      "Queued",
      "Needs input",
      "Review",
      "New column",
      "Done",
    ]);
    expect(checkLayout(added.layout)).toEqual({ errors: [], warnings: [] });
    const atEnd = addColumn(added.layout, ids.done)!;
    expect(names(atEnd.layout).slice(-3)).toEqual(["New column", "New column 2", "Done"]);
  });

  test("stops at the most columns a board can have", () => {
    let layout = standardLayout;
    for (let added = addColumn(layout, null); added; added = addColumn(layout, null))
      layout = added.layout;
    expect(layout.columns).toHaveLength(12);
  });

  test("moves columns within the board, and never stacks the first", () => {
    expect(names(moveColumn(standardLayout, ids.done, 0))[0]).toBe("Done");
    expect(names(moveColumn(standardLayout, ids.drafts, 99)).at(-1)).toBe("Drafts");
    expect(moveColumn(standardLayout, ids.queued, 0).columns[0]).toMatchObject({
      name: "Queued",
      stacked: false,
    });
  });

  test("removing a column removes the buttons and rules that lead to it", () => {
    const { layout, id } = addColumn(standardLayout, ids.review)!;
    const linked = updateColumn(
      updateColumn(layout, ids.review, {
        buttons: [
          { label: null, action: "none", to: id },
          ...findColumn(standardLayout, ids.review)!.buttons,
        ],
      }),
      ids.working,
      { whenFinished: id },
    );
    expect(removeColumn(linked, id)).toEqual(standardLayout);
    // The board's own rules need a new choice instead of a guess.
    expect(checkLayout(removeColumn(standardLayout, ids.review)).errors).toEqual([
      { columnId: null, message: "Choose a column for: cards whose agent finished." },
    ]);
  });

  test("a new button leads somewhere the column doesn't already", () => {
    const review = findColumn(standardLayout, ids.review)!;
    expect(addButton(standardLayout, review)).toEqual([
      ...review.buttons,
      { label: null, action: "stop", to: ids.drafts },
    ]);
    const full = { ...review, buttons: Array(3).fill(review.buttons[0]) };
    expect(addButton(standardLayout, full)).toBeNull();
  });
});

test("changing what a button does keeps its column when it can", () => {
  const review = findColumn(standardLayout, ids.review)!;
  const button = { label: "Go", action: "none", to: ids.drafts } as const;
  const change = (action: ButtonAction) => changeAction(standardLayout, review, button, action);
  expect(change("merge")).toEqual({ label: "Go", action: "merge", to: ids.drafts });
  expect(change("stop").to).toBe(ids.drafts);
  // Drafts can't hold done tasks.
  expect(change("finish")).toEqual({ label: "Go", action: "finish", to: ids.done });
  const done = change("finish");
  expect(changeAction(standardLayout, review, done, "merge").to).toBe(ids.done);
  expect(changeAction(standardLayout, review, done, "run").to).toBe(ids.queued);
});

test("asks where cards go only for removed columns that have some", () => {
  const { layout, id } = addColumn(standardLayout, ids.review)!;
  const parked = {
    ...card("pending_approval"),
    placement: { columnId: id, status: "pending_approval" as const },
  };
  const draft = { layout: standardLayout, moves: {} };
  expect(reviewDraft(layout, draft, [card("draft")])).toMatchObject({ errors: [], removed: [] });
  const review = reviewDraft(layout, draft, [parked]);
  expect(review.removed).toMatchObject([{ column: { id }, count: 1 }]);
  expect(review.errors).toHaveLength(1);
  const chosen = { ...draft, moves: { [id]: ids.review } };
  expect(reviewDraft(layout, chosen, [parked]).errors).toEqual([]);
});

test("the standard map follows the run and shows the input detour and its return", () => {
  const routes = workflowRoutes(standardLayout);
  const { main, input } = workflowColumns(standardLayout, routes);
  expect(main.map(({ name }) => name)).toEqual(["Drafts", "Queued", "Working", "Review", "Done"]);
  expect(input?.id).toBe(ids.needsInput);
  expect(routes.filter(({ from }) => from === ids.needsInput)).toEqual([
    { from: ids.needsInput, to: ids.queued, label: "Reply", kind: "manual" },
    { from: ids.needsInput, to: ids.queued, label: "Retry", kind: "manual" },
  ]);
});

test("the map follows finish overrides and keeps running cards in their own column", () => {
  const agentReview = uuidv7();
  const layout = presetLayout("agentReview", () => agentReview);
  const routes = workflowRoutes(layout);
  expect(
    routes.find(({ from, label }) => from === ids.working && label === "Agent finishes"),
  ).toMatchObject({ to: agentReview, kind: "automatic" });
  expect(routes.filter(({ from }) => from === agentReview)).toEqual([
    { from: agentReview, to: ids.review, label: "Agent finishes", kind: "automatic" },
    { from: agentReview, to: agentReview, label: "Agent needs input", kind: "automatic" },
    { from: agentReview, to: ids.review, label: "Skip", kind: "manual" },
  ]);
});

test("the map can show an invalid draft with a missing landing column", () => {
  const layout = removeColumn(standardLayout, ids.needsInput);
  const routes = workflowRoutes(layout);
  expect(routes.some(({ to }) => to === ids.needsInput)).toBe(false);
  expect(workflowColumns(layout, routes).main).toHaveLength(layout.columns.length);
});

test("a preset is ready to save when cards in removed columns share a destination", () => {
  const saved = presetLayout("backlog", uuidv7);
  const next = presetLayout("agentReview", uuidv7);
  const tasks = [card("draft"), card("draft"), card("working"), card("done")];
  const draft = draftFromPreset(saved, next, tasks);

  expect(draft.moves).toEqual({ [saved.landing.draft]: ids.drafts });
  expect(reviewDraft(saved, draft, tasks).errors).toEqual([]);
});

test("a preset asks for a destination when cards from one column would go to different places", () => {
  const id = uuidv7();
  const saved = presetLayout("agentReview", () => id);
  const tasks = (["working", "pending_approval"] as const).map((status) => ({
    ...card(status),
    placement: { columnId: id, status },
  }));
  const draft = draftFromPreset(saved, standardLayout, tasks);

  expect(draft.moves).toEqual({});
  expect(reviewDraft(saved, draft, tasks).errors).toEqual([
    { columnId: null, message: "Choose where the cards in “Agent review” go." },
  ]);
});

test("explains the board, and can't save it unchanged", () => {
  const render = (layout: BoardLayout, replaces = false) =>
    renderToStaticMarkup(
      createElement(BoardEditor, {
        layout,
        previous: null,
        replaces,
        tasks: [],
        initialColumnId: ids.review,
        busy: false,
        onSave: vi.fn(),
        onClose: vi.fn(),
      }),
    );
  const html = render(standardLayout);
  expect(html).toContain("Workflow map");
  expect(html).toMatch(/aria-label="Edit Review" aria-pressed="true"/);
  expect(html).toContain("Routes for Review");
  expect(html).toContain("Cards whose agent finished");
  expect(html).toContain("no agent can loop");
  // Each button says what pressing it does.
  expect(html).toContain('placeholder="Merge"');
  expect(html).toContain('placeholder="Done"');
  expect(html).toMatch(/<input type="radio"[^>]*Button 1 is the main button"[^>]*checked=""/);
  const select = (name: string) =>
    new RegExp(`<select aria-label="${name}".*?</select>`).exec(html)![0];
  expect(select("Button 1 action")).toContain('selected="">Merge</option>');
  expect(select("Where button 1 moves the task after merging")).toMatch(
    /<option[^>]*>Drafts<\/option>.*selected="">Stay here<\/option>.*>Done<\/option>/,
  );
  expect(select("Button 2 action")).toContain('selected="">Mark done</option>');
  // Only a column that finishes tasks can hold done ones.
  expect(select("Where button 2 moves the task").match(/<option/g)).toHaveLength(1);
  expect(html).toContain("If there are conflicts, you can have the agent resolve them.");
  expect(html).toMatch(/aria-selected="true"[^>]*>(?:(?!<\/button>).)*Review/);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save<\/button>/);
  expect(render(standardLayout, true)).toMatch(
    /<button type="button" class="[^"]*">Save<\/button>/,
  );
  const broken = render(updateColumn(standardLayout, ids.review, { buttons: [] }));
  expect(broken).toContain("Fix before saving");
  expect(broken).toContain("Cards in “Review” are stuck.");
});
