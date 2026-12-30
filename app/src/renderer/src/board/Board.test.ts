import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { BOARD_COLUMN_IDS, uuidv7, type BoardLayout, type Task } from "#schema";

import { presetLayout, standardLayout } from "../../../shared/board-layout";
import { mergeLayouts } from "../../../shared/workflows";
import { addColumn, moveColumn, updateColumn } from "./board-draft";
import { Board } from "./Board";
import { useResumeEstimate } from "./ResumeGauge";

vi.mock("./ResumeGauge", () => ({ useResumeEstimate: vi.fn() }));

const task: Task = {
  id: uuidv7(),
  projectId: uuidv7(),
  deviceId: uuidv7(),
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  title: "Keep the assigned model",
  body: "Prompt",
  status: "queued",
  needsInputReason: null,
  provider: "codex",
  model: "assigned-model",
  effortLevel: "low",
  tags: [],
};

function render(tasks: Task[], options: Partial<ComponentProps<typeof Board>> = {}) {
  return renderToStaticMarkup(
    createElement(Board, {
      layout: standardLayout,
      tasks,
      projects: [],
      runningTaskIds: new Set<string>(),
      cliTaskIds: new Set<string>(),
      activityPreviews: new Map(),
      busy: false,
      onSelect: vi.fn(),
      onOpenEpic: vi.fn(),
      onMove: vi.fn(),
      onCreate: vi.fn(),
      onEditColumn: vi.fn(),
      ...options,
    }),
  );
}

test("renders stored assignments and a stable default label for unresolved drafts", () => {
  const tasks: Task[] = [
    task,
    { ...task, id: uuidv7(), model: null, effortLevel: null },
    { ...task, id: uuidv7(), status: "draft", provider: null, model: null, effortLevel: null },
    { ...task, id: uuidv7(), status: "draft", provider: null, model: "explicit-model" },
  ];
  const html = render(tasks);
  expect(html).toContain("assigned-model");
  expect(html).toContain("explicit-model");
  expect(html).toContain("Default</span>");
});

test("tags a task with its epic's name", () => {
  const epicId = uuidv7();
  const epicTitles = new Map([[epicId, "Launch plan"]]);
  const html = render([{ ...task, epicId }], { epicTitles });
  expect(html).toContain('title="Epic: Launch plan"');
  expect(html).toContain(">Launch plan</span>");
  expect(render([task], { epicTitles })).not.toContain("Epic:");
});

test("shows a provider's logo with an accessible name, and text where there is no logo", () => {
  const logo = render([task]);
  expect(logo).toContain('role="img" aria-label="Codex" title="Codex"');
  expect(logo).not.toContain(">Codex");
  const custom = render([{ ...task, provider: "custom" }]);
  expect(custom).not.toContain('aria-label="Custom"');
  expect(custom).toContain(">Custom · ");
});

test("renders a result as card text and omits duplicate or stale previews", () => {
  const review = { ...task, id: uuidv7(), status: "pending_approval" } satisfies Task;
  const queued = { ...task, title: "A title from the prompt", body: "A title from the prompt" };
  const html = render([review, queued], {
    activityPreviews: new Map([
      [review.id, { text: "Added the <KeyboardShortcut> component." }],
      [queued.id, { text: "Stale result" }],
    ]),
  });
  expect(html).toContain("Added the &lt;KeyboardShortcut&gt; component.");
  expect(html).not.toContain("Stale result");
  expect(html).not.toContain(">Prompt<");
  expect(html.match(/>A title from the prompt</g)).toHaveLength(1);
});

test("shows an opted-in warm cache indicator immediately before the timestamp", () => {
  const updatedAt = Date.now();
  const review = {
    ...task,
    updatedAt,
    provider: "claude",
    status: "pending_approval",
  } satisfies Task;
  const cache = { contextTokens: 2_000, recacheTokens: 1_800, expiresAt: updatedAt + 60_000 };
  const estimate = vi.mocked(useResumeEstimate);
  estimate.mockReturnValue({ retryResumes: false, freshAt: null, cache });

  expect(render([review])).not.toContain('aria-label="Warm cache"');
  expect(estimate).not.toHaveBeenCalled();

  const options = { showWarmCacheIndicators: true };
  expect(render([review], options)).toMatch(
    /aria-label="Warm cache".*<\/span><time .*?>just now<\/time>/,
  );
  expect(estimate).toHaveBeenCalledWith(review.id, updatedAt, "claude");

  for (const expiresAt of [updatedAt, null]) {
    estimate.mockReturnValue({
      retryResumes: false,
      freshAt: null,
      cache: { ...cache, expiresAt },
    });
    expect(render([review], options)).not.toContain('aria-label="Warm cache"');
  }
  estimate.mockReset();
});

test("skips cache lookups for stale, queued, running and Codex tasks", () => {
  const updatedAt = Date.now();
  const fresh = { ...task, updatedAt, provider: "claude" } satisfies Task;
  const running = { ...fresh, id: uuidv7(), status: "needs_input" } satisfies Task;
  const review = { ...fresh, status: "pending_approval" } satisfies Task;
  render(
    [
      fresh,
      running,
      { ...review, id: uuidv7(), updatedAt: updatedAt - 60 * 60 * 1_000 },
      { ...review, id: uuidv7(), provider: "codex" },
    ],
    { showWarmCacheIndicators: true, runningTaskIds: new Set([running.id]) },
  );
  expect(useResumeEstimate).not.toHaveBeenCalled();
});

test("marks only cards with an open terminal pane", () => {
  const tasks = [task, { ...task, id: uuidv7(), title: "No open terminal" }];
  expect(render(tasks)).not.toContain('aria-label="Terminal pane open"');
  const html = render(tasks, { terminalTaskIds: new Set([task.id]) });
  expect(html.match(/aria-label="Terminal pane open"/g)).toHaveLength(1);
  expect(html).toMatch(
    /Keep the assigned model(?:(?!<\/button>).)*aria-label="Terminal pane open"/,
  );
});

test("shows branch icons only on worktree cards and distinguishes merged work", () => {
  const merged = { ...task, id: uuidv7(), title: "Merged task", status: "done" } satisfies Task;
  const shared = { ...task, id: uuidv7(), title: "Shared checkout" };
  const tasks = [task, merged, shared];
  const disabled = render(tasks, {
    cardWorkspaces: new Map([[task.id, { label: "Merging", merged: null }]]),
  });
  expect(disabled).toContain(">Merging</span>");
  expect(disabled).not.toContain("data-merged");
  const html = render(tasks, {
    cardWorkspaces: new Map([
      [task.id, { label: "Merging", merged: false }],
      [merged.id, { label: null, merged: true }],
    ]),
  });
  expect(html.match(/data-merged=/g)).toHaveLength(2);
  expect(html).toMatch(
    /Keep the assigned model(?:(?!<\/button>).)*data-merged="false" role="img" aria-label="Worktree"/,
  );
  expect(html).toMatch(
    /Merged task(?:(?!<\/button>).)*data-merged="true" role="img" aria-label="Worktree merged"/,
  );
});

test("says CLI next to the provider of a task whose latest run was in the CLI", () => {
  expect(render([task])).not.toContain("CLI");
  expect(render([task], { cliTaskIds: new Set([task.id]) })).toMatch(
    /aria-label="Codex".*<\/span><span[^>]*>CLI · <span[^>]*>assigned-model/,
  );
});

const columnNames = (html: string) =>
  [...html.matchAll(/<section[^>]*aria-label="([^"]*)"/g)].map(([, name]) => name);

test("the standard board shows Queued below Working only while tasks wait", () => {
  expect(columnNames(render([]))).toEqual(["Drafts", "Working", "Needs input", "Review", "Done"]);
  expect(columnNames(render([task]))).toEqual([
    "Drafts",
    "Working",
    "Queued",
    "Needs input",
    "Review",
    "Done",
  ]);
});

test("shows an empty column set to Always in its saved position", () => {
  const { layout, id } = addColumn(standardLayout, BOARD_COLUMN_IDS.review)!;
  const reordered = moveColumn(layout, id, 1);
  const backlog = updateColumn(reordered, id, { name: "Backlog", show: "withCards" });
  expect(columnNames(render([], { layout: backlog }))).not.toContain("Backlog");
  const shown = updateColumn(backlog, id, { show: "always" });
  expect(columnNames(render([], { layout: shown }))).toEqual([
    "Drafts",
    "Backlog",
    "Working",
    "Needs input",
    "Review",
    "Done",
  ]);
});

test("board cards open the task without showing column actions", () => {
  const draft = { ...task, status: "draft" } satisfies Task;
  const review = { ...task, id: uuidv7(), title: "Ready", status: "pending_approval" } as Task;
  const html = render([draft, review]);
  expect(html).toContain(draft.title);
  expect(html).toContain(review.title);
  expect(html).not.toContain(`aria-label="Queue: ${draft.title}"`);
  expect(html).not.toContain(`aria-label="Done: ${review.title}"`);
});

test("shows what the agent is doing when the column doesn't say it", () => {
  const layout = presetLayout("agentReview", uuidv7);
  const review = layout.columns.find(({ name }) => name === "Agent review")!;
  const working = {
    ...task,
    status: "working",
    placement: { columnId: review.id, status: "working" },
  } satisfies Task;
  const html = render([working], { layout });
  const section = html.slice(html.indexOf('aria-label="Agent review"'));
  expect(section.slice(0, section.indexOf("</section>"))).toContain(">Working</span>");
  expect(html).toContain("Runs an agent when a card arrives");
  expect(render([{ ...task, status: "working" }]).match(/>Working<\/span>/g)).toHaveLength(1);
});

test("a collapsed column shows its count, even without cards", () => {
  const layout: BoardLayout = {
    ...standardLayout,
    columns: standardLayout.columns.map((item) =>
      item.id === BOARD_COLUMN_IDS.done ? { ...item, show: "hidden" } : item,
    ),
  };
  const done = { ...task, title: "Shipped", status: "done" } satisfies Task;
  const empty = render([], { layout });
  expect(columnNames(empty)).toContain("Done");
  expect(empty).toContain('aria-label="Show Done, 0 cards"');
  const html = render([done], { layout });
  expect(html).toContain('aria-label="Show Done, 1 card"');
  expect(html).not.toContain("Shipped");
});

test("a column that collapses when empty is a strip until it has cards", () => {
  const layout = updateColumn(standardLayout, BOARD_COLUMN_IDS.queued, {
    show: "collapsedWhenEmpty",
  });
  const empty = render([], { layout });
  expect(columnNames(empty)).toContain("Queued");
  expect(empty).toContain('aria-label="Show Queued, 0 cards"');
  const html = render([task], { layout });
  expect(columnNames(html)).toEqual(columnNames(empty));
  expect(html).not.toContain('aria-label="Show Queued');
  expect(html).not.toContain('aria-label="Hide Queued"');
  expect(html).toContain(task.title);
});

test("a column that never shows leaves out its cards and their count", () => {
  const layout: BoardLayout = {
    ...standardLayout,
    columns: standardLayout.columns.map((item) =>
      item.id === BOARD_COLUMN_IDS.done ? { ...item, show: "never" } : item,
    ),
  };
  const done = { ...task, title: "Shipped", status: "done" } satisfies Task;
  const html = render([done], { layout });
  expect(columnNames(html)).toEqual(["Drafts", "Working", "Needs input", "Review"]);
  expect(html).not.toContain("Show Done");
  expect(html).not.toContain("Shipped");
});

test("each card is in the column its own workflow puts it in", () => {
  const work = presetLayout("agentReview", uuidv7);
  const review = work.columns.find(({ name }) => name === "Agent review")!;
  const placed = {
    ...task,
    status: "pending_approval" as const,
    placement: { columnId: review.id, status: "pending_approval" as const },
  };
  const jobs = { ...placed, id: uuidv7(), projectId: uuidv7(), title: "Job task" };
  const html = render([{ ...placed, title: "Personal task" }, jobs], {
    layout: mergeLayouts([standardLayout, work]),
    layoutFor: (projectId) => (projectId === jobs.projectId ? work : standardLayout),
  });
  const column = (name: string) =>
    new RegExp(`<section[^>]*aria-label="${name}".*?</section>`).exec(html)![0];
  expect(column("Agent review")).toContain("Job task");
  expect(column("Agent review")).not.toContain("Personal task");
  expect(column("Review")).toContain("Personal task");
});
