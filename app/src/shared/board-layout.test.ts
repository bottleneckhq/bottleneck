import {
  BOARD_COLUMN_IDS as ids,
  uuidv7,
  type BoardColumn,
  type BoardLayout,
  type ButtonAction,
  type FinishRule,
} from "#schema";
import { describe, expect, test } from "vitest";

import {
  agentReviewInstructions,
  arrangeByWorkflow,
  buttonLabel,
  checkLayout,
  columnStacks,
  describeButton,
  describeColumn,
  finishColumnIds,
  landingColumnId,
  layoutPresets,
  placeTask,
  presetLayout,
  readLayout,
  relocateCards,
  resolveColumn,
  standardLayout,
} from "./board-layout.js";

const card = (status: "draft" | "working" | "pending_approval" | "done", columnId?: string) => ({
  id: uuidv7(),
  status,
  ...(columnId && { placement: { columnId, status } }),
});

function edit(id: string, changes: Partial<BoardColumn>, layout = standardLayout): BoardLayout {
  return {
    ...layout,
    columns: layout.columns.map((item) => (item.id === id ? { ...item, ...changes } : item)),
  };
}
function add(item: Partial<BoardColumn> & { id: string; name: string }, layout = standardLayout) {
  const column: BoardColumn = {
    tone: "draft",
    show: "always",
    stacked: false,
    arrival: { action: "none" },
    whenFinished: null,
    buttons: [],
    ...item,
  };
  return { ...layout, columns: [...layout.columns.slice(0, -1), column, layout.columns.at(-1)!] };
}
const errors = (layout: BoardLayout) => checkLayout(layout).errors.map(({ message }) => message);
const warnings = (layout: BoardLayout) =>
  checkLayout(layout).warnings.map(({ message }) => message);
const names = (layout: BoardLayout) => layout.columns.map(({ name }) => name);

test.each(layoutPresets)("the $name preset has no errors or warnings", ({ id }) => {
  expect(checkLayout(presetLayout(id, uuidv7))).toEqual({ errors: [], warnings: [] });
});

test("reads saved layouts, and falls back when one can't be used", () => {
  expect(readLayout(undefined)).toEqual({ layout: standardLayout, problem: null });
  const future = { ...edit(ids.review, { name: "Verify" }), future: 1 };
  expect(readLayout(future)).toEqual({ layout: future, problem: null });
  for (const broken of [
    {},
    { ...standardLayout, columns: [] },
    { ...standardLayout, columns: standardLayout.columns.slice(1) },
    { ...standardLayout, columns: [...standardLayout.columns, standardLayout.columns[0]] },
  ])
    expect(readLayout(broken)).toEqual({ layout: standardLayout, problem: expect.any(String) });
});

describe("finding a card's column", () => {
  const qa = uuidv7();
  const layout = add({
    id: qa,
    name: "QA",
    buttons: [{ label: null, action: "finish", to: ids.done }],
  });

  test("uses its placement only while the status and column still match", () => {
    expect(resolveColumn(layout, card("pending_approval")).name).toBe("Review");
    expect(resolveColumn(layout, card("pending_approval", qa)).name).toBe("QA");
    expect(resolveColumn(standardLayout, card("pending_approval", qa)).name).toBe("Review");
    expect(
      resolveColumn(layout, {
        status: "working",
        placement: { columnId: qa, status: "pending_approval" },
      }).name,
    ).toBe("Working");
  });

  test("stores a placement only when it differs from the status's column", () => {
    const task = { ...card("pending_approval", qa) } as unknown as Parameters<typeof placeTask>[1];
    expect(placeTask(layout, task, ids.review)).not.toHaveProperty("placement");
    expect(placeTask(layout, task, ids.done).placement).toEqual({
      columnId: ids.done,
      status: "pending_approval",
    });
  });
});

test("a column's own agent keeps its card there until it finishes", () => {
  const layout = presetLayout("agentReview", uuidv7);
  const review = layout.columns.find(({ name }) => name === "Agent review")!;
  const working = layout.columns.find(({ id }) => id === ids.working)!;
  for (const status of ["queued", "working", "needs_input"] as const)
    expect(landingColumnId(layout, review, status)).toBe(review.id);
  expect(landingColumnId(layout, working, "needs_input")).toBe(ids.needsInput);
  expect(landingColumnId(layout, working, "pending_approval")).toBe(review.id);
  expect(landingColumnId(layout, review, "pending_approval")).toBe(ids.review);
  expect(landingColumnId(layout, review, "draft")).toBe(ids.drafts);
});

describe("rules for where a card goes", () => {
  const [merges, answers] = [uuidv7(), uuidv7()];
  const toDone = [{ label: null, action: "finish", to: ids.done } as const];
  const board = add(
    { id: merges, name: "Ready to merge", buttons: toDone },
    add({ id: answers, name: "Answers", buttons: toDone }),
  );
  const merge = (unmerged: boolean, to: string): FinishRule => ({
    when: { kind: "merge", unmerged },
    to,
  });
  const folder = (changed: boolean, to: string): FinishRule => ({
    when: { kind: "folder", changed },
    to,
  });
  const working = (changes: Partial<BoardColumn>, layout = board) =>
    edit(ids.working, changes, layout);
  const finished = (layout: BoardLayout, unmerged: boolean, folderChanged: boolean | null = null) =>
    landingColumnId(
      layout,
      layout.columns.find(({ id }) => id === ids.working)!,
      "pending_approval",
      { outcome: { unmerged, folderChanged } },
    );

  test("the first rule that matches wins, and the rest follow the column", () => {
    const layout = working({ finishRules: [folder(true, answers), merge(true, merges)] });
    expect(finished(layout, true)).toBe(merges);
    expect(finished(layout, false, true)).toBe(answers);
    expect(finished(layout, false, false)).toBe(ids.review);
    // A folder that can't be read matches neither of its conditions.
    const both = working({ finishRules: [folder(true, answers), folder(false, merges)] });
    expect(finished(both, false, null)).toBe(ids.review);
    const first = working({ finishRules: [merge(false, answers), folder(true, merges)] });
    expect(finished(first, false, true)).toBe(answers);
    const elsewhere = { ...layout, columns: layout.columns.filter(({ id }) => id !== merges) };
    expect(finished(elsewhere, true)).toBe(ids.review);
    // Nothing is known about a task the user or the CLI finished.
    const from = layout.columns.find(({ id }) => id === ids.working)!;
    expect(landingColumnId(layout, from, "pending_approval")).toBe(ids.review);
  });

  test("cards that need input go by reason, unless their own column keeps them", () => {
    const preset = presetLayout("agentReview", uuidv7);
    const layout = working(
      { needsInputRules: [{ when: { kind: "reason", reason: "auth" }, to: answers }] },
      add({ id: answers, name: "Sign in", buttons: toDone }, preset),
    );
    const column = (name: string) => layout.columns.find((item) => item.name === name)!;
    const stopped = (name: string, reason: "auth" | "question") =>
      landingColumnId(layout, column(name), "needs_input", { reason });
    expect(stopped("Working", "auth")).toBe(answers);
    // Its agent couldn't start.
    expect(stopped("Queued", "auth")).toBe(answers);
    expect(stopped("Working", "question")).toBe(ids.needsInput);
    expect(stopped("Agent review", "auth")).toBe(column("Agent review").id);
  });

  test("replying is a way out of a column for cards that need input", () => {
    const waiting = uuidv7();
    const layout = add({ id: waiting, name: "Questions" });
    expect(errors(layout)).toEqual([
      "Cards in “Questions” are stuck. Add a button that moves them on.",
    ]);
    const when = { kind: "reason", reason: "question" } as const;
    expect(errors(working({ needsInputRules: [{ when, to: waiting }] }, layout))).toEqual([]);
  });

  test("can finish tasks, and say where ones with unmerged changes wait", () => {
    const direct = edit(ids.working, { whenFinished: ids.done });
    expect(checkLayout(direct)).toEqual({ errors: [], warnings: [] });
    expect(errors(working({ finishRules: [merge(false, ids.done)] }))).toEqual([]);
    const done = direct.columns.find(({ id }) => id === ids.working)!;
    expect(finishColumnIds(direct, done)).toEqual([ids.done, ids.review]);
    expect(describeColumn(direct, done)).toContain("Tasks with unmerged changes wait in “Review”.");
  });

  test("a workflow doesn't need a Review column", () => {
    const { landing, columns } = standardLayout;
    const layout: BoardLayout = {
      columns: columns
        .filter(({ id }) => id !== ids.review)
        .map((item) => {
          if (item.id === ids.working) return { ...item, whenFinished: ids.done };
          if (item.id !== ids.needsInput) return item;
          return {
            ...item,
            buttons: [
              { label: null, action: "merge", to: ids.done },
              { label: null, action: "finish", to: ids.done },
            ],
          };
        }),
      landing: { ...landing, pending_approval: ids.needsInput },
    };
    expect(errors(layout)).toEqual([]);
  });

  test("a card can't be in a column that disagrees on whether it is done", () => {
    const archive = uuidv7();
    const layout = add({ id: archive, name: "Archive", arrival: { action: "finish" } });
    expect(resolveColumn(layout, card("done", archive)).id).toBe(archive);
    expect(resolveColumn(layout, card("draft", archive)).id).toBe(ids.drafts);
  });

  test("can't lead nowhere, or run agents in a loop", () => {
    const when = { kind: "reason", reason: "auth" } as const;
    expect(errors(working({ needsInputRules: [{ when, to: ids.done }] }))).toEqual([
      "Cards that need your input can't go to “Done”, which is only for done tasks.",
    ]);
    expect(errors(working({ finishRules: [merge(true, uuidv7())] }))).toEqual([
      "“Working” sends cards to a column that isn't on the board.",
    ]);
    const preset = presetLayout("agentReview", uuidv7);
    const review = preset.columns.find(({ name }) => name === "Agent review")!;
    // Only one of the ways out of Agent review comes back to it.
    const loop = edit(review.id, { finishRules: [merge(true, ids.working)] }, preset);
    expect(errors(loop).join()).toContain("Agents would run forever");
    const silent = { arrival: { action: "run", instructions: "" } } as const;
    expect(
      errors(edit(merges, silent, working({ finishRules: [merge(true, merges)] }))).join(),
    ).toContain("“Ready to merge” runs an agent on work another agent finished");
  });

  test("warns about a rule that can never apply", () => {
    const never = (rules: FinishRule[]) =>
      warnings(working({ finishRules: rules })).filter((message) => message.includes("never"));
    expect(never([merge(true, merges), merge(false, answers)])).toEqual([]);
    expect(never([folder(true, answers), merge(false, merges)])).toEqual([]);
    expect(never([merge(true, merges), merge(true, answers)])).toHaveLength(1);
    expect(never([merge(false, answers), folder(true, merges)])).toEqual([
      "The rule “Project folder has changes” in “Working” never applies, because a rule above it already covers those cards.",
    ]);
  });

  test("a covered way out doesn't count as a loop", () => {
    const preset = presetLayout("agentReview", uuidv7);
    const review = preset.columns.find(({ name }) => name === "Agent review")!;
    const rules = [merge(true, ids.review), merge(false, ids.review)];
    const layout = edit(review.id, { finishRules: rules, whenFinished: ids.working }, preset);
    expect(errors(layout)).toEqual([]);
  });

  test("describes them", () => {
    const layout = working({ finishRules: [merge(true, merges), merge(false, ids.working)] });
    expect(
      describeColumn(
        layout,
        layout.columns.find(({ id }) => id === ids.working)!,
      ),
    ).toContain(
      "When the agent finishes: has changes to merge → “Ready to merge”; nothing to merge → stays here; otherwise → “Review”.",
    );
  });
});

describe("what blocks saving", () => {
  test("a column that cards can't leave", () => {
    expect(errors(add({ id: uuidv7(), name: "Parking" }))).toEqual([
      "Cards in “Parking” are stuck. Add a button that moves them on.",
    ]);
    expect(errors(edit(ids.review, { buttons: [] }))).toContain(
      "Cards in “Review” are stuck. Add a button that moves them on.",
    );
    const [a, b] = [uuidv7(), uuidv7()];
    const circle = add(
      { id: a, name: "A", buttons: [{ label: null, action: "none", to: b }] },
      add({ id: b, name: "B", buttons: [{ label: null, action: "none", to: a }] }),
    );
    expect(errors(circle)).toHaveLength(2);
    expect(errors(circle)[0]).toContain("can never be finished");
  });

  test("agents that would run forever", () => {
    const fix = uuidv7();
    const layout = presetLayout("agentReview", uuidv7);
    const review = layout.columns.find(({ name }) => name === "Agent review")!;
    const arrival = { action: "run", instructions: "Fix it." } as const;
    const loop = add(
      { id: fix, name: "Fix", arrival, whenFinished: review.id },
      edit(review.id, { whenFinished: fix }, layout),
    );
    expect(errors(loop).join()).toMatch(/run forever: (Agent review → Fix → Agent review|Fix → )/);
    const backToWork = edit(review.id, { whenFinished: ids.working }, layout);
    expect(errors(backToWork).join()).toContain("Agents would run forever");
  });

  test("but not an agent column whose cards stay", () => {
    const arrival = { action: "run", instructions: "Check it." } as const;
    expect(errors(edit(ids.review, { arrival }))).toEqual([]);
  });

  test("an automatic agent without instructions, which would repeat the whole task", () => {
    expect(errors(edit(ids.review, { arrival: { action: "run", instructions: " " } }))).toEqual([
      "“Review” runs an agent on work another agent finished. Tell it what to do.",
    ]);
  });

  test("nowhere for finished cards with unmerged changes to wait", () => {
    const landing = { ...standardLayout.landing, pending_approval: ids.done };
    expect(errors({ ...standardLayout, landing }).join()).toContain("unmerged changes wait there");
    const stopped = { ...standardLayout.landing, needs_input: ids.done };
    expect(errors({ ...standardLayout, landing: stopped }).join()).toContain("only for done tasks");
  });

  test("no way to run or finish", () => {
    const none = { arrival: { action: "none" } } as const;
    expect(errors(edit(ids.done, none))).toContain(
      "No column finishes tasks. Set one to “Mark done” when a card arrives.",
    );
    expect(errors(edit(ids.working, none, edit(ids.queued, none)))).toContain(
      "No column runs an agent. Set one to “Run agent” when a card arrives.",
    );
  });

  test("missing columns, bad names, and buttons that go nowhere", () => {
    const columns = standardLayout.columns.filter(({ id }) => id !== ids.review);
    expect(errors({ ...standardLayout, columns })).toEqual([
      "Choose a column for: cards whose agent finished.",
    ]);
    expect(
      errors(edit(ids.review, { buttons: [{ label: null, action: "none", to: uuidv7() }] })),
    ).toEqual(["“Review” sends cards to a column that isn't on the board."]);
    expect(errors(edit(ids.review, { name: " " }))).toEqual(["Name this column."]);
    expect(errors(edit(ids.review, { name: "done" }))).toEqual([
      "Two columns are named “Done”. Rename one.",
    ]);
    expect(errors(edit(ids.review, { name: "x".repeat(31) }))).toHaveLength(1);
  });
});

test("a button's column has to suit its action", () => {
  const problems = (action: ButtonAction, to: string) =>
    errors(
      edit(ids.review, {
        buttons: [
          { label: null, action: "finish", to: ids.done },
          { label: "Go", action, to },
        ],
      }),
    );
  // A merge can go anywhere, and only a merge can leave its card where it is.
  for (const to of [ids.review, ids.done, ids.drafts]) expect(problems("merge", to)).toEqual([]);
  expect(problems("run", ids.review)).toEqual([
    "The “Go” button in “Review” goes to its own column.",
  ]);
  expect(problems("finish", ids.drafts)).toEqual([
    "The “Go” button in “Review” marks tasks done, but “Drafts” isn't a column for done tasks.",
  ]);
  for (const action of ["none", "run", "stop"] as const) {
    expect(problems(action, ids.drafts)).toEqual([]);
    expect(problems(action, ids.done).join()).toContain("“Done”, which is only for done tasks");
  }
  // Done cards can move between columns that hold them.
  const archive = uuidv7();
  const layout = add({ id: archive, name: "Archive", arrival: { action: "finish" } });
  const moves = { buttons: [{ label: null, action: "none" as const, to: archive }] };
  expect(errors(edit(ids.done, moves, layout))).toEqual([]);
});

test("warns when tasks with nothing to merge would have no button", () => {
  const merge = { label: null, action: "merge", to: ids.done } as const;
  const layout = edit(ids.review, { buttons: [merge] });
  expect(errors(layout)).toEqual([]);
  expect(warnings(layout)).toEqual([
    "Tasks in “Review” with nothing to merge have no button that moves them on.",
  ]);
  // A merge that leaves its card in place never gets it to Done.
  expect(errors(edit(ids.review, { buttons: [{ ...merge, to: ids.review }] }))).toContain(
    "Cards in “Review” are stuck. Add a button that moves them on.",
  );
});

describe("boards saved before buttons had an action", () => {
  const review = (buttons: object[]) => {
    const saved = edit(ids.review, { buttons: buttons as BoardColumn["buttons"] });
    const { layout, problem } = readLayout(saved);
    expect(problem).toBeNull();
    return layout.columns.find(({ id }) => id === ids.review)!.buttons;
  };
  const merge = { label: null, action: "merge", to: ids.review };
  const done = { label: null, action: "finish", to: ids.done };

  test("take it from the column each led to", () => {
    const { columns } = standardLayout;
    const old = columns.map((item) => ({
      ...item,
      buttons: item.buttons
        .filter(({ action }) => action !== "merge")
        .map(({ label, to }) => ({ label, to })),
    }));
    expect(readLayout({ ...standardLayout, columns: old })).toEqual({
      layout: standardLayout,
      problem: null,
    });
  });

  test("split the button that merged or marked done", () => {
    expect(review([{ label: null, to: ids.done }])).toEqual([merge, done]);
    expect(
      review([
        { label: "Again", to: ids.queued },
        { label: "Ship", to: ids.done, main: true },
      ]),
    ).toEqual([
      { label: "Again", action: "run", to: ids.queued },
      { ...merge, main: true },
      { ...done, label: "Ship" },
    ]);
    // A label that promises a merge stays with the button that merges.
    expect(review([{ label: "Merge it", to: ids.done }])).toEqual([
      { ...merge, label: "Merge it" },
      done,
    ]);
  });

  test("only mark done when the column has no room for another button", () => {
    const buttons = [ids.done, ids.queued, ids.drafts].map((to) => ({ label: null, to }));
    expect(review(buttons).map(({ action }) => action)).toEqual(["finish", "run", "stop"]);
  });
});

describe("column order", () => {
  test("shows columns stacked from either side below the one between them", () => {
    const layout = edit(
      ids.drafts,
      { stacked: true, stackUnder: "next" },
      edit(ids.needsInput, { stacked: true }),
    );
    expect(columnStacks(layout.columns).map((stack) => stack.map(({ name }) => name))).toEqual([
      ["Working", "Queued", "Drafts", "Needs input"],
      ["Review"],
      ["Done"],
    ]);
  });

  test("warns about backwards orders without blocking them", () => {
    const unstacked = edit(ids.queued, { stacked: false });
    const backwards = { ...unstacked, columns: [...unstacked.columns].reverse() };
    expect(errors(backwards)).toEqual([]);
    expect(warnings(backwards)).toEqual(
      expect.arrayContaining([
        "The main button in “Drafts” moves cards left, to “Queued”.",
        "New cards don't start in the first column.",
        "“Done” isn't the last column.",
      ]),
    );
  });

  test.each(layoutPresets)("arranges a shuffled $name board without warnings", ({ id }) => {
    const layout = presetLayout(id, uuidv7);
    expect(names(arrangeByWorkflow(layout))).toEqual(names(layout));
    const shuffled = { ...layout, columns: [...layout.columns].reverse() };
    const arranged = arrangeByWorkflow(shuffled);
    expect([...names(arranged)].sort()).toEqual([...names(layout)].sort());
    expect(checkLayout(arranged)).toEqual({ errors: [], warnings: [] });
  });

  test("warns when a column that waits for the user is hidden", () => {
    for (const show of ["hidden", "never"] as const)
      expect(warnings(edit(ids.needsInput, { show }))).toEqual([
        "“Needs input” is hidden, so it is easy to miss cards that are waiting for you.",
      ]);
    expect(warnings(edit(ids.drafts, { show: "hidden" }))).toEqual([]);
  });
});

describe("cards under a new layout", () => {
  const qa = uuidv7();
  const layout = add({
    id: qa,
    name: "QA",
    buttons: [{ label: null, action: "finish", to: ids.done }],
  });

  test("stay put when only the rules change", () => {
    const draft = card("draft");
    const next = { ...layout, landing: { ...layout.landing, draft: qa } };
    const { cards, errors } = relocateCards(standardLayout, next, new Map(), [draft]);
    expect(errors).toEqual([]);
    expect(cards.map(({ to }) => to.name)).toEqual(["Drafts"]);
  });

  test("need a destination when their column is removed", () => {
    const task = card("pending_approval", qa);
    const missing = relocateCards(layout, standardLayout, new Map(), [task]);
    expect(missing.errors.map(({ message }) => message)).toEqual([
      "Choose where the cards in “QA” go.",
    ]);
    const moved = relocateCards(layout, standardLayout, new Map([[qa, ids.review]]), [task]);
    expect(moved).toMatchObject({ errors: [], cards: [{ to: { id: ids.review } }] });
  });

  test("can't be finished or reopened by a layout change", () => {
    const task = card("pending_approval", qa);
    const finishing = relocateCards(layout, standardLayout, new Map([[qa, ids.done]]), [task]);
    expect(finishing.errors).toHaveLength(1);
    const changed = edit(qa, { arrival: { action: "finish" } }, layout);
    expect(relocateCards(layout, changed, new Map(), [task]).errors).toHaveLength(1);
    const reopened = edit(ids.done, { arrival: { action: "none" } }, layout);
    expect(relocateCards(layout, reopened, new Map(), [card("done")]).errors).toHaveLength(1);
  });
});

test("names buttons after what they do", () => {
  const layout = presetLayout("agentReview", uuidv7);
  const review = layout.columns.find(({ name }) => name === "Agent review")!;
  const label = (action: ButtonAction, to: string) =>
    buttonLabel(layout, { label: null, action, to });
  expect(label("run", ids.queued)).toBe("Queue");
  expect(label("run", review.id)).toBe("Agent review");
  expect(label("none", ids.queued)).toBe("Queued");
  expect(label("finish", ids.done)).toBe("Done");
  expect(label("merge", ids.done)).toBe("Merge");
  expect(buttonLabel(layout, { label: "Ship", action: "merge", to: ids.done })).toBe("Ship");
  expect(agentReviewInstructions).not.toBe("");
});

test("the board's order follows the main button, wherever it is in the list", () => {
  const layout = edit(ids.review, {
    buttons: [
      { label: null, action: "finish", to: ids.done },
      { label: null, action: "stop", to: ids.drafts, main: true },
    ],
  });
  expect(checkLayout(layout).warnings.map(({ message }) => message)).toContain(
    "The main button in “Review” moves cards left, to “Drafts”.",
  );
});

test("describes what a button does", () => {
  const layout = presetLayout("agentReview", uuidv7);
  const review = layout.columns.find(({ name }) => name === "Agent review")!;
  const describe = (action: ButtonAction, to: string) =>
    describeButton(layout, ids.review, { label: null, action, to });
  expect(describe("merge", ids.done)).toMatch(/^Merges .* marks it done in “Done”\. .*conflicts/);
  expect(describe("merge", ids.review)).toContain("then leaves it in this column.");
  expect(describe("merge", ids.drafts)).toContain("then moves it to “Drafts”.");
  expect(describe("merge", review.id)).toContain("“Agent review” without starting an agent.");
  expect(describe("finish", ids.done)).toContain("without merging");
  expect(describe("run", review.id)).toContain("instructions from “Agent review”");
  expect(describe("run", ids.queued)).toContain("last attempt again");
  expect(describe("run", ids.drafts)).toContain("waits in “Drafts”");
  expect(describe("stop", ids.drafts)).toContain("back into a draft");
  expect(describe("none", ids.drafts)).toBe(
    "Moves the task to “Drafts”. No agent starts or stops.",
  );
});

test("describes what a column does", () => {
  const layout = presetLayout("agentReview", uuidv7);
  const describeNamed = (name: string) =>
    describeColumn(
      layout,
      layout.columns.find((item) => item.name === name)!,
    );
  expect(describeNamed("Working")).toBe(
    "Cards an agent is working on go here. Moving a card here starts its agent. When the agent finishes, the card goes to “Agent review”.",
  );
  expect(describeNamed("Agent review")).toBe(
    "Moving a card here runs its agent with your instructions. When the agent finishes, the card goes to “Review”. The Skip button sends a card to “Review”.",
  );
});
