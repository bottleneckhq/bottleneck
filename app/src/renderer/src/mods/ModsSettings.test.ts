import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { exampleMod } from "./example";
import { ModsSettings, movedId } from "./ModsSettings";
import type { ModsState } from "./use-mods";

function render(bundled: boolean, enabled: boolean, busy = false, inNewPanes = true) {
  const mods: ModsState = {
    pages: [{ ...exampleMod, bundled, enabled, inNewPanes }],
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

test.each([true, false])("personal mod deletion is available when enabled=%s", (enabled) => {
  const html = render(false, enabled);
  expect(html).toContain(`Delete ${exampleMod.manifest.name}`);
  expect(html).toContain(`${enabled ? "Disable" : "Enable"} ${exampleMod.manifest.name}`);
  expect(html).not.toContain("Delete mod and data");
});

test("bundled mods offer disable without deletion", () => {
  const html = render(true, true);
  expect(html).toContain(`Disable ${exampleMod.manifest.name}`);
  expect(html).not.toContain(`Delete ${exampleMod.manifest.name}`);
});

test("deletion is disabled while another mod mutation is pending", () => {
  expect(render(false, true, true)).toMatch(/<button[^>]*aria-label="Delete [^"]+"[^>]*disabled/);
});

test("mod cards are draggable and offer keyboard reordering", () => {
  const html = render(false, true);
  expect(html).toContain('draggable="true"');
  expect(html).toContain(`aria-label="Move ${exampleMod.manifest.name}"`);
  expect(render(false, true, true)).toContain('draggable="false"');
});

test("the new panes switch shows what a blank pane lists", () => {
  const toggle = (enabled: boolean, inNewPanes: boolean) =>
    render(false, enabled, false, inNewPanes).match(/<input[^>]*role="switch"[^>]*>/)![0];
  expect(toggle(true, true)).toContain('checked=""');
  expect(toggle(true, false)).not.toContain("checked");
  expect(toggle(true, false)).not.toContain("disabled");
  expect(toggle(false, true)).toContain('disabled=""');
  expect(toggle(false, true)).not.toContain("checked");
});

test("movedId moves an ID to a new position", () => {
  expect(movedId(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
  expect(movedId(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
});
