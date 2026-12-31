import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { shellPaneKinds, type ModPage } from "../../../contract/mod/index";
import type { PaneContent } from "./layout";
import { PaneMenu } from "./PaneMenu";

const terminal: ModPage = {
  manifest: {
    id: "bottleneck.terminal",
    name: "Terminal",
    version: "1.0.0",
    modApiVersion: 1,
    apiVersion: 1,
    entry: "index.js",
    page: { title: "Terminal" },
    operations: [],
  },
  script: "",
  css: "",
  enabled: true,
  bundled: true,
  inNewPanes: true,
};

function render(
  content: PaneContent | null,
  taskTitle?: string,
  assignedTask = false,
  onlyPane = false,
) {
  return renderToStaticMarkup(
    createElement(PaneMenu, {
      content,
      taskTitle,
      assignedTask,
      onlyPane,
      entries: [terminal, ...shellPaneKinds.map((kind) => ({ kind, inNewPanes: true }))],
      onChoose: vi.fn(),
      onPickTask: vi.fn(),
      onSplit: vi.fn(),
      onClose: vi.fn(),
    }),
  );
}
/** Labels of the checked content choices. */
const checked = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-checked="true"[^>]*>.*?<span>([^<]*)/g)].map(
    ([, text]) => text,
  );

test("an empty pane offers content and pane actions but nothing to clear", () => {
  const html = render(null);
  expect(html).toContain('aria-label="Pane menu: Empty pane"');
  expect(checked(html)).toEqual([]);
  for (const label of [
    "Terminal",
    "Browser",
    "Task List",
    "Task Detail…",
    "Split right",
    "Split down",
    "Close pane",
  ])
    expect(html).toContain(`<span>${label}</span>`);
  expect(html).not.toContain("Clear pane");
});

test("closing a workspace's only pane is labeled as closing the workspace", () => {
  const html = render(null, undefined, false, true);
  expect(html).toContain("<span>Close workspace</span>");
  expect(html).not.toContain("<span>Close pane</span>");
});

test("names and checks the pane's selected content", () => {
  const mod = render({ kind: "mod", id: "bottleneck.terminal" });
  expect(mod).toContain('aria-label="Pane menu: Terminal"');
  expect(checked(mod)).toEqual(["Terminal"]);
  expect(mod).toContain("Clear pane");

  const task = render({ kind: "task", id: "01986d48-9f1f-702e-ad97-9dd80e951403" }, "Fix panes");
  expect(task).toContain('aria-label="Pane menu: Fix panes"');
  expect(checked(task)).toEqual(["Task Detail…"]);

  const browser = render({ kind: "browser", url: "https://example.com/" });
  expect(browser).toContain('aria-label="Pane menu: Browser"');
  expect(checked(browser)).toEqual(["Browser"]);

  const taskList = render({ kind: "task-list" });
  expect(taskList).toContain('aria-label="Pane menu: Task List"');
  expect(checked(taskList)).toEqual(["Task List"]);
});

test("keeps an unavailable mod identifiable and replaceable", () => {
  const html = render({ kind: "mod", id: "personal.gone" });
  expect(html).toContain('aria-label="Pane menu: personal.gone"');
  expect(checked(html)).toEqual(["personal.gone"]);
  expect(html).toContain("<span>Terminal</span>");
});

test("the assigned task's pane can split or close its workspace", () => {
  const html = render(
    { kind: "task", id: "01986d48-9f1f-702e-ad97-9dd80e951403" },
    "Fix panes",
    true,
  );
  expect(html).toContain('aria-label="Pane menu: Fix panes"');
  for (const label of ["Split right", "Split down", "Close workspace"])
    expect(html).toContain(`<span>${label}</span>`);
  for (const label of [
    "Terminal",
    "Browser",
    "Task List",
    "Task Detail…",
    "Clear pane",
    "Close pane",
  ])
    expect(html).not.toContain(`<span>${label}</span>`);
});
