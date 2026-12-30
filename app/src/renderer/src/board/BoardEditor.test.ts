import {
  BOARD_COLUMN_IDS as ids,
  DEFAULT_WORKFLOW_ID,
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
  columnStacks,
  findColumn,
  presetLayout,
  standardLayout,
} from "../../../shared/board-layout";
import type { Workflow } from "../../../shared/workflows";
import {
  addButton,
  addColumn,
  addRule,
  changeAction,
  columnsToShare,
  draftFromPreset,
  moveColumn,
  raiseRule,
  removeColumn,
  reviewDraft,
  setRules,
  stackColumn,
  updateColumn,
} from "./board-draft";
import { workflowRoutes } from "./board-workflow";
import { BoardEditor } from "./BoardEditor";

const names = (layout: BoardLayout) => layout.columns.map(({ name }) => name);
const stacks = (layout: BoardLayout) =>
  columnStacks(layout.columns).map((stack) => stack.map(({ name }) => name));
const card = (status: TaskStatus) => ({ id: uuidv7(), status });
const renderEditor = (
  layout: BoardLayout,
  initialColumnId: string,
  replaces = false,
  others: readonly Workflow[] = [],
) =>
  renderToStaticMarkup(
    createElement(BoardEditor, {
      layout,
      previous: null,
      replaces,
      tasks: [],
      initialColumnId,
      busy: false,
      workflow: { id: DEFAULT_WORKFLOW_ID, name: "Default", isNew: false },
      others,
      usedBy: [],
      onOpen: vi.fn(),
      onCreate: vi.fn(),
      onDelete: vi.fn(),
      onAssign: vi.fn(),
      onSave: vi.fn(),
      onClose: vi.fn(),
    }),
  );
const mapColumns = (html: string) =>
  [...html.matchAll(/aria-label="Edit ([^"]+)" aria-pressed=/g)].map(([, name]) => name);

describe("sharing columns between workflows", () => {
  const work = presetLayout("agentReview", uuidv7);
  const review = work.columns.find(({ name }) => name === "Agent review")!;
  const others: Workflow[] = [{ id: uuidv7(), name: "Work", layout: work }];
  const from = { column: review, workflow: others[0]! };

  test("offers the other workflows' columns, with what they do", () => {
    expect(columnsToShare(standardLayout, others)).toEqual([from]);
    // It goes where it is in Work, whatever is selected.
    const added = addColumn(standardLayout, ids.drafts, { others, from })!;
    expect(names(added.layout)).toEqual(names(work));
    expect(added.id).toBe(review.id);
    expect(findColumn(added.layout, review.id)).toEqual(review);
    expect(checkLayout(added.layout).errors).toEqual([]);
    expect(columnsToShare(added.layout, others)).toEqual([]);
  });

  test("drops moves to columns this workflow doesn't have", () => {
    const small = removeColumn(standardLayout, ids.review);
    const added = addColumn(small, null, { others, from })!;
    expect(findColumn(added.layout, review.id)).toMatchObject({
      whenFinished: null,
      buttons: [{ action: "finish", to: ids.done }],
    });
  });

  test("a new column's name is new to every workflow", () => {
    const named = addColumn(work, null)!.layout;
    const added = addColumn(standardLayout, null, { others: [{ ...others[0]!, layout: named }] })!;
    expect(findColumn(added.layout, added.id)!.name).toBe("New column 2");
  });

  test("says what is shared, and where the workflow's columns can come from", () => {
    const html = renderEditor(standardLayout, ids.review, false, others);
    expect(html).toContain("also change in Work");
    expect(html).toContain("Agent review (Work)");
    expect(html).toMatch(/<select[^>]*aria-label="Workflow"/);
    expect(renderEditor(standardLayout, ids.review)).not.toContain("also change in");
  });
});

describe("changing a draft", () => {
  test("a new column goes after the chosen one and already works", () => {
    const added = addColumn(standardLayout, ids.review)!;
    expect(names(added.layout)).toEqual([
      "Drafts",
      "Queued",
      "Working",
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

  test("moves columns within the board, and never stacks one below nothing", () => {
    expect(names(moveColumn(standardLayout, ids.done, 0))[0]).toBe("Done");
    expect(names(moveColumn(standardLayout, ids.drafts, 99)).at(-1)).toBe("Drafts");
    const last = moveColumn(standardLayout, ids.queued, 99).columns.at(-1)!;
    expect(last).toMatchObject({ name: "Queued", stacked: false });
    expect(last).not.toHaveProperty("stackUnder");
    const after = moveColumn(standardLayout, ids.queued, 2);
    expect(moveColumn(after, ids.queued, 0).columns[0]).toMatchObject({ stacked: false });
  });

  test("a stacked column stays below the same one when they trade places", () => {
    const swapped = moveColumn(standardLayout, ids.queued, 2);
    expect(names(swapped).slice(0, 3)).toEqual(["Drafts", "Working", "Queued"]);
    expect(stacks(swapped)[1]).toEqual(["Working", "Queued"]);
    expect(moveColumn(swapped, ids.queued, 1)).toEqual(standardLayout);
    expect(moveColumn(standardLayout, ids.working, 1)).toEqual(swapped);
  });

  test("stacks a column below either neighbor", () => {
    const own = stackColumn(standardLayout, ids.queued, null);
    expect(stacks(own).slice(0, 3)).toEqual([["Drafts"], ["Queued"], ["Working"]]);
    expect(stacks(stackColumn(own, ids.queued, "previous"))[0]).toEqual(["Drafts", "Queued"]);
    expect(stackColumn(own, ids.queued, "next")).toEqual(standardLayout);
    // Queued is below Working until Working goes below Queued.
    const flipped = stackColumn(standardLayout, ids.working, "previous");
    expect(stacks(flipped)[1]).toEqual(["Queued", "Working"]);
  });

  test("a column added inside a stack joins it", () => {
    const { layout } = addColumn(standardLayout, ids.queued)!;
    expect(stacks(layout)[1]).toEqual(["Working", "New column", "Queued"]);
  });

  test("offers both neighbors as places to stack below", () => {
    const html = renderEditor(standardLayout, ids.queued);
    expect(html).toContain('<option value="previous">Below Drafts</option>');
    expect(html).toContain('<option value="next" selected="">Below Working</option>');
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
      {
        whenFinished: id,
        finishRules: [{ when: { kind: "merge", unmerged: true }, to: id }],
        needsInputRules: [{ when: { kind: "reason", reason: "auth" }, to: id }],
      },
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

test("a new rule checks something else and starts where cards already go", () => {
  const working = (layout: BoardLayout) => findColumn(layout, ids.working)!;
  let layout = standardLayout;
  for (let next = addRule(layout, working(layout), "finishRules"); next;)
    next = addRule((layout = next), working(next), "finishRules");
  const rules = working(layout).finishRules!;
  expect(rules.map(({ when }) => when)).toEqual([
    { kind: "merge", unmerged: true },
    { kind: "merge", unmerged: false },
    { kind: "folder", changed: true },
    { kind: "folder", changed: false },
  ]);
  expect(new Set(rules.map(({ to }) => to))).toEqual(new Set([ids.review]));
  expect(checkLayout(layout).errors).toEqual([]);
  expect(raiseRule(rules, 2).map((rule) => rules.indexOf(rule))).toEqual([0, 2, 1, 3]);
  const asked = addRule(standardLayout, working(standardLayout), "needsInputRules")!;
  expect(working(asked).needsInputRules).toEqual([
    { when: { kind: "reason", reason: "question" }, to: ids.needsInput },
  ]);
  // A board whose last rule was removed is the same as one that never had any.
  expect(setRules(layout, ids.working, "finishRules", [])).toEqual(standardLayout);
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
  const after = reviewDraft(layout, chosen, [parked]);
  expect(after.errors).toEqual([]);
  expect(after.counts).toEqual(new Map([[ids.review, 1]]));
});

test("the standard map uses board order and shows the needs-input return routes", () => {
  const routes = workflowRoutes(standardLayout);
  expect(mapColumns(renderEditor(standardLayout, ids.needsInput))).toEqual(names(standardLayout));
  expect(routes.filter(({ from }) => from === ids.needsInput)).toEqual([
    { from: ids.needsInput, to: ids.queued, label: "Reply", kind: "manual" },
    { from: ids.needsInput, to: ids.queued, label: "Retry", kind: "manual" },
  ]);
});

test("the map moves a new column next to Drafts when the draft order changes", () => {
  const { layout, id } = addColumn(standardLayout, ids.review)!;
  const backlog = updateColumn(layout, id, { name: "Backlog", show: "withCards" });
  expect(mapColumns(renderEditor(backlog, id)).indexOf("Backlog")).toBe(5);
  const reordered = moveColumn(backlog, id, 1);
  const html = renderEditor(reordered, id);
  expect(mapColumns(html)).toEqual([
    "Drafts",
    "Backlog",
    "Queued",
    "Working",
    "Needs input",
    "Review",
    "Done",
  ]);
  expect(html).toContain("This column is off the board while empty.");
  expect(html).toContain("Always show this column");
  expect(renderEditor(updateColumn(reordered, id, { show: "always" }), id)).not.toContain(
    "Always show this column",
  );
  const collapsed = renderEditor(updateColumn(reordered, id, { show: "hidden" }), id);
  expect(collapsed).toContain("0 cards · collapsed");
  expect(collapsed).not.toContain("Always show this column");
  const whenEmpty = renderEditor(updateColumn(reordered, id, { show: "collapsedWhenEmpty" }), id);
  expect(whenEmpty).toContain("0 cards · collapsed");
  expect(whenEmpty).not.toContain("Always show this column");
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

test("the map shows a route for each rule, and a reply from every column that needs input", () => {
  const merges = uuidv7();
  const preset = presetLayout("separateMerges", () => merges);
  const layout = updateColumn(preset, ids.working, {
    needsInputRules: [{ when: { kind: "reason", reason: "question" }, to: ids.review }],
  });
  const routes = workflowRoutes(layout);
  const found = (column: string) =>
    routes.filter(({ from }) => from === column).map(({ to, label, short }) => [to, label, short]);
  expect(found(ids.working)).toEqual([
    [merges, "Agent finishes: has changes to merge", "To merge"],
    [ids.review, "Agent finishes: anything else", "Otherwise"],
    [ids.review, "Agent needs input: asks a question or fails", "Question"],
    [ids.needsInput, "Agent needs input: anything else", "Needs input"],
  ]);
  expect(found(ids.review)[0]).toEqual([ids.queued, "Reply", undefined]);
});

test("the map can show an invalid draft with a missing landing column", () => {
  const layout = removeColumn(standardLayout, ids.needsInput);
  const routes = workflowRoutes(layout);
  expect(routes.some(({ to }) => to === ids.needsInput)).toBe(false);
  expect(mapColumns(renderEditor(layout, ids.working))).toEqual(names(layout));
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

test("edits an agent column's rules", () => {
  const layout = presetLayout("separateMerges", uuidv7);
  const html = renderEditor(layout, ids.working);
  const select = (name: string) =>
    new RegExp(`<select aria-label="${name}".*?</select>`).exec(html)![0];
  expect(select("Finish rule 1 condition")).toContain('selected="">Has changes to merge</option>');
  const to = select("Where finish rule 1 sends the card");
  expect(to).toContain('selected="">Go to Ready to merge</option>');
  // It is marked done there only if nothing is left to merge.
  expect(to).toContain("Go to Done");
  expect(select("Where other finished cards go")).toContain("default (Review)");
  expect(html).toContain("When the agent needs input");
  const review = renderEditor(layout, ids.review);
  expect(review).not.toContain("When the agent finishes here");
  expect(review).not.toContain("When the agent needs input");
});

test("explains the board, and can't save it unchanged", () => {
  const html = renderEditor(standardLayout, ids.review);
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
  expect(renderEditor(standardLayout, ids.review, true)).toMatch(
    /<button type="button" class="[^"]*">Save<\/button>/,
  );
  const broken = renderEditor(
    updateColumn(standardLayout, ids.review, { buttons: [] }),
    ids.review,
  );
  expect(broken).toContain("Fix before saving");
  expect(broken).toContain("Cards in “Review” are stuck.");
});
