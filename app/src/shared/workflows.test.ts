import {
  BOARD_COLUMN_IDS as ids,
  DEFAULT_WORKFLOW_ID,
  uuidv7,
  type BoardColumn,
  type BoardLayout,
} from "#schema";
import { describe, expect, test } from "vitest";

import { checkLayout, columnStacks, presetLayout, standardLayout } from "./board-layout.js";
import {
  checkSharedNames,
  isBoardSetting,
  mergeLayouts,
  shareColumns,
  workflowIdFor,
  workflowsInView,
  type Workflow,
} from "./workflows.js";

const names = (layout: BoardLayout) => layout.columns.map(({ name }) => name);
const workflow = (name: string, layout: BoardLayout): Workflow => ({ id: uuidv7(), name, layout });
/** The standard board with a column after another one. */
function insert(after: string, changes: Partial<BoardColumn>, layout = standardLayout) {
  const review = standardLayout.columns.find(({ id }) => id === ids.review)!;
  const columns = layout.columns.flatMap((item) =>
    item.id === after ? [item, { ...review, id: uuidv7(), ...changes }] : [item],
  );
  return { ...layout, columns };
}

describe("a project's workflow", () => {
  const [project, other, group, work, personal] = Array.from({ length: 5 }, () => uuidv7()) as [
    string,
    string,
    string,
    string,
    string,
  ];
  const groups = [{ id: group, name: "Work", projectIds: [project] }];
  const known = new Set([work, personal]);
  const resolve = (
    projects: Record<string, string>,
    inGroup: Record<string, string>,
    id = project,
  ) => workflowIdFor(id, { projects, groups: inGroup }, groups, known);

  test("is its own choice, then its group's, then Default", () => {
    expect(resolve({ [project]: personal }, { [group]: work })).toBe(personal);
    expect(resolve({ [project]: DEFAULT_WORKFLOW_ID }, { [group]: work })).toBe(
      DEFAULT_WORKFLOW_ID,
    );
    expect(resolve({}, { [group]: work })).toBe(work);
    expect(resolve({}, { [group]: work }, other)).toBe(DEFAULT_WORKFLOW_ID);
    expect(resolve({}, {})).toBe(DEFAULT_WORKFLOW_ID);
  });

  test("skips a choice whose workflow is gone", () => {
    expect(resolve({ [project]: uuidv7() }, { [group]: work })).toBe(work);
    expect(resolve({ [project]: uuidv7() }, { [group]: uuidv7() })).toBe(DEFAULT_WORKFLOW_ID);
  });
});

test("the board shows the workflows of the projects in view", () => {
  const work = workflow("Work", presetLayout("agentReview", uuidv7));
  const [a, b] = [uuidv7(), uuidv7()];
  const board = { layout: standardLayout, workflows: [work], projectWorkflows: { [a]: work.id } };
  const shown = (projectIds: string[], groupWorkflow?: string) =>
    workflowsInView(board, projectIds, groupWorkflow).map(({ name }) => name);
  expect(shown([a, b])).toEqual(["Default", "Work"]);
  expect(shown([a])).toEqual(["Work"]);
  expect(shown([b])).toEqual(["Default"]);
  expect(shown([])).toEqual(["Default"]);
  expect(shown([], work.id)).toEqual(["Work"]);
  expect(shown([], uuidv7())).toEqual(["Default"]);
});

describe("one board for several workflows", () => {
  test("puts each extra column after the one it follows", () => {
    const verify = insert(ids.review, { name: "Verify" });
    const both = mergeLayouts([
      standardLayout,
      presetLayout("agentReview", uuidv7),
      verify,
      presetLayout("backlog", uuidv7),
    ]);
    expect(names(both)).toEqual([
      "Backlog",
      "Drafts",
      "Queued",
      "Working",
      "Needs input",
      "Agent review",
      "Review",
      "Verify",
      "Done",
    ]);
    expect(mergeLayouts([verify])).toBe(verify);
  });

  test("keeps stacks together", () => {
    const stacks = (layout: BoardLayout) =>
      columnStacks(layout.columns).map((stack) => stack.map(({ name }) => name));
    // Queued sits below Working, which comes after it.
    const between = insert(
      ids.queued,
      { name: "Ready" },
      {
        ...standardLayout,
        columns: standardLayout.columns.map((item) => ({ ...item, stacked: false })),
      },
    );
    expect(stacks(mergeLayouts([standardLayout, between])).slice(0, 3)).toEqual([
      ["Drafts"],
      ["Working", "Queued"],
      ["Ready"],
    ]);
    const below = insert(ids.review, { name: "Verify", stacked: true });
    expect(stacks(mergeLayouts([standardLayout, below]))).toContainEqual(["Review", "Verify"]);
  });
});

test("different columns can't have the same name in two workflows", () => {
  const others = [workflow("Work", presetLayout("agentReview", uuidv7))];
  const clash = insert(ids.working, { name: "agent review" });
  expect(checkSharedNames(standardLayout, others)).toEqual([]);
  expect(checkSharedNames(clash, others).map(({ message }) => message)).toEqual([
    "The Work workflow already has a “Agent review” column. Rename this one, or remove it and add that column instead.",
  ]);
  // Two shared columns can swap names.
  const swapped = {
    ...standardLayout,
    columns: standardLayout.columns.map((item) =>
      item.id === ids.review
        ? { ...item, name: "Done" }
        : item.id === ids.done
          ? { ...item, name: "Review" }
          : item,
    ),
  };
  expect(checkSharedNames(swapped, others)).toEqual([]);
});

test("a preset uses the other workflows' columns", () => {
  const theirs = presetLayout("agentReview", uuidv7);
  const review = theirs.columns.find(({ name }) => name === "Agent review")!;
  const others = [workflow("Work", theirs)];
  const shared = shareColumns(presetLayout("agentReview", uuidv7), others);
  expect(shared).toEqual(theirs);
  expect(shared.columns.find(({ id }) => id === ids.working)!.whenFinished).toBe(review.id);
  // This preset calls Drafts “Ready”, which would rename it in every workflow.
  const backlog = shareColumns(presetLayout("backlog", uuidv7), others);
  expect(names(backlog).slice(0, 2)).toEqual(["Backlog", "Drafts"]);
  expect(checkLayout(backlog).errors).toEqual([]);
});

test("only the board service writes workflows", () => {
  for (const key of [
    "board.layout",
    "board.previousLayout",
    "board.assignments",
    `board.workflow.${uuidv7()}`,
  ])
    expect(isBoardSetting(key)).toBe(true);
  expect(isBoardSetting("ui.projectGroups")).toBe(false);
});
