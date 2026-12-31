import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type { PaneEntry } from "../../../contract/mod/index";
import { exampleMod } from "./example";
import { ModsSettings, movedId } from "./ModsSettings";
import type { ModsState } from "./use-mods";

function render(bundled: boolean, enabled: boolean, busy = false, inNewPanes = true) {
  const page = { ...exampleMod, bundled, enabled, inNewPanes };
  return renderEntries([page], busy);
}

function renderEntries(paneEntries: PaneEntry[], busy = false) {
  const mods: ModsState = {
    pages: [],
    shellPanes: [],
    order: [],
    paneEntries,
    sdk: "",
    errors: [],
    loading: false,
    busy,
    refresh: vi.fn(),
    setEnabled: vi.fn(),
    setInNewPanes: vi.fn(),
    reorder: vi.fn(),
    save: vi.fn(),
    delete: vi.fn(),
  };
  return renderToStaticMarkup(createElement(ModsSettings, { mods }));
}

const { name } = exampleMod.manifest;

test.each([true, false])("personal mods offer every action when enabled=%s", (enabled) => {
  const html = render(false, enabled);
  for (const action of ["Copy mod", "Edit mod", "Delete mod"]) expect(html).toContain(action);
  expect(html).not.toContain("Bundled");
  expect(html).not.toContain("Delete mod and data");
});

test("bundled mods are labeled and can only be copied", () => {
  const html = render(true, true);
  expect(html).toContain("Bundled");
  expect(html).toContain("Copy mod");
  expect(html).not.toContain("Edit mod");
  expect(html).not.toContain("Delete mod");
});

test("the actions menu is disabled while a mod mutation is pending", () => {
  const button = new RegExp(`<button[^>]*aria-label="More actions for ${name}"[^>]*>`);
  expect(render(false, true).match(button)![0]).not.toContain("disabled");
  expect(render(false, true, true).match(button)![0]).toContain('disabled=""');
});

test("mod rows are draggable and offer keyboard reordering", () => {
  const html = render(false, true);
  expect(html).toContain('draggable="true"');
  expect(html).toContain(`aria-label="Move ${name}"`);
  expect(render(false, true, true)).toContain('draggable="false"');
});

test("API operations are in details that start collapsed", () => {
  const html = render(false, true);
  expect(html).toContain('aria-expanded="false"');
  expect(html).toMatch(/<div[^>]*hidden=""[^>]*><p[^>]*>API operations: /);
});

test("the switch shows whether a mod is enabled", () => {
  const toggle = (enabled: boolean) =>
    render(false, enabled).match(/<input[^>]*role="switch"[^>]*>/)![0];
  expect(toggle(true)).toContain('checked=""');
  expect(toggle(false)).not.toContain("checked");
});

test("the eye shows what a blank pane lists", () => {
  const eye = (enabled: boolean, inNewPanes: boolean) =>
    render(false, enabled, false, inNewPanes).match(
      new RegExp(`<button[^>]*aria-label="Show ${name} in new panes"[^>]*>`),
    )![0];
  expect(eye(true, true)).toContain('aria-pressed="true"');
  expect(eye(true, false)).toContain('aria-pressed="false"');
  expect(eye(true, false)).not.toContain("disabled");
  expect(eye(false, true)).toContain('disabled=""');
  expect(eye(false, true)).toContain('aria-pressed="false"');
});

test("built-in panes can be moved and hidden, but not disabled or copied", () => {
  const html = renderEntries([
    { kind: "files", inNewPanes: true },
    { kind: "task", inNewPanes: false },
  ]);
  expect(html).toContain("Built-in");
  expect(html).toContain('aria-label="Move Files"');
  expect(html).toMatch(/aria-label="Show Files in new panes" aria-pressed="true"/);
  expect(html).toMatch(/aria-label="Show Task Detail in new panes" aria-pressed="false"/);
  expect(html).not.toContain('role="switch"');
  expect(html).not.toContain("Copy mod");
});

test("movedId moves an ID to a new position", () => {
  expect(movedId(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
  expect(movedId(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
});
