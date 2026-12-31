import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { shellPaneKinds, type ModPage, type ShellPane } from "../../../contract/mod/index";
import type { PaneContent } from "./layout";
import { paneOptionKey, paneOptions } from "./pane-options";
import { PaneIcon } from "./PaneIcon";
import { PanePicker } from "./PanePicker";

const shellPanes: ShellPane[] = shellPaneKinds.map((kind) => ({ kind, inNewPanes: true }));

function modPage(id: string, title: string, enabled = true): ModPage {
  return {
    manifest: {
      id,
      name: title,
      version: "1.0.0",
      modApiVersion: 1,
      apiVersion: 1,
      entry: "index.js",
      page: { title },
      operations: [],
    },
    script: "",
    css: "",
    enabled,
    bundled: false,
    inNewPanes: true,
  };
}

test("an empty pane shows the search focus target and all available choices", () => {
  const html = renderToStaticMarkup(
    createElement(PanePicker, {
      entries: [
        modPage("personal.notes", "Notes"),
        modPage("personal.hidden", "Hidden", false),
        ...shellPanes,
      ],
      onChoose: vi.fn(),
      onPickTask: vi.fn(),
      onClose: vi.fn(),
    }),
  );

  expect(html).toContain('data-pane-focus="" role="combobox" aria-label="Search panes"');
  for (const title of ["Notes", "Files", "Browser", "Task List", "Task Detail…"]) {
    expect(html).toContain(`<span>${title}</span>`);
  }
  expect(html).not.toContain("Hidden");
  expect(html).toContain("<hr");
  expect([...html.matchAll(/<span>([^<]*)/g)].at(-1)?.[1]).toBe("Close pane");
});

test("closing a workspace's only pane is labeled as closing the workspace", () => {
  const html = renderToStaticMarkup(
    createElement(PanePicker, {
      entries: shellPanes,
      onlyPane: true,
      onChoose: vi.fn(),
      onPickTask: vi.fn(),
      onClose: vi.fn(),
    }),
  );
  expect(html).toContain("<span>Close workspace</span>");
  expect(html).not.toContain("<span>Close pane</span>");
});

test("a mod's own icon is drawn as a mask, never as markup, with a generic fallback", () => {
  const icon = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>';
  const own = renderToStaticMarkup(createElement(PaneIcon, { kind: "mod", icon }));
  expect(own).toContain("mask-image");
  expect(own).not.toContain("<svg");
  expect(renderToStaticMarkup(createElement(PaneIcon, { kind: "mod" }))).toContain("<svg");
});

test("pane suggestions prefer title prefixes and match case-insensitively", () => {
  const pages = [
    modPage("personal.web", "Web Browser"),
    modPage("personal.logs", "Logs"),
    ...shellPanes,
  ];
  expect(paneOptions(pages, " BrO ").map(({ title }) => title)).toEqual(["Browser", "Web Browser"]);
  expect(paneOptions(pages, "detail").map(({ content }) => content)).toEqual([{ kind: "task" }]);
  expect(paneOptions(pages, "no match")).toEqual([]);
});

test("new panes offer only the mods chosen for them, plus a pane's current mod", () => {
  const pages = [
    modPage("personal.notes", "Notes"),
    { ...modPage("personal.logs", "Logs"), inNewPanes: false },
    { ...modPage("personal.off", "Off", false), inNewPanes: false },
  ];
  const mods = (current?: string) =>
    paneOptions(pages, "", current)
      .filter(({ content }) => content.kind === "mod")
      .map(({ title }) => title);

  expect(mods()).toEqual(["Notes"]);
  expect(mods("personal.logs")).toEqual(["Notes", "Logs"]);
  expect(mods("personal.off")).toEqual(["Notes"]);
});

test("built-in panes follow the given order and can be hidden, except from their own pane", () => {
  const entries = [
    { kind: "browser" as const, inNewPanes: true },
    modPage("personal.notes", "Notes"),
    { kind: "files" as const, inNewPanes: false },
  ];
  const titles = (content: PaneContent | null) =>
    paneOptions(entries, "", paneOptionKey(content)).map(({ title }) => title);
  expect(titles(null)).toEqual(["Browser", "Notes"]);
  expect(titles({ kind: "files" })).toEqual(["Browser", "Notes", "Files"]);
});
