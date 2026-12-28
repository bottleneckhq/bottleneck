import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { uuidv7, type Task } from "#schema";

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
      tasks,
      projects: [],
      runningTaskIds: new Set<string>(),
      cliTaskIds: new Set<string>(),
      activityPreviews: new Map(),
      selectedId: null,
      busy: false,
      onSelect: vi.fn(),
      onMove: vi.fn(),
      onCreate: vi.fn(),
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
  estimate.mockReturnValue({ retryResumes: false, cache });

  expect(render([review])).not.toContain('aria-label="Warm cache"');
  expect(estimate).not.toHaveBeenCalled();

  const options = { showWarmCacheIndicators: true };
  expect(render([review], options)).toMatch(
    /aria-label="Warm cache".*<\/span><time .*?>just now<\/time>/,
  );
  expect(estimate).toHaveBeenCalledWith(review.id, updatedAt, "claude");

  for (const expiresAt of [updatedAt, null]) {
    estimate.mockReturnValue({ retryResumes: false, cache: { ...cache, expiresAt } });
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
