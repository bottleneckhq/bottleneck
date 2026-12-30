import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { DelegateDialog, delegateDirections } from "./DelegateDialog";

test.each([
  ["/delegate", ""],
  ["  /delegate  ", ""],
  ["/delegate keep docs\nseparate", "keep docs\nseparate"],
  ["/delegated", null],
  ["Please /delegate", null],
  ["", null],
])("reads directions from %j", (reply, directions) => {
  expect(delegateDirections(reply)).toBe(directions);
});

function render(epicTitle: string | undefined, allowsEpics = true) {
  return renderToStaticMarkup(
    createElement(DelegateDialog, {
      directions: "Keep docs separate",
      epicTitle,
      allowsEpics,
      onSend: async () => {},
      onClose: () => {},
    }),
  );
}

test("starts on a new epic, or the task's own", () => {
  const own = render("Launch");
  expect(own).toContain(">Keep docs separate</textarea>");
  expect(own).toContain('<option value="current" selected="">Launch</option>');
  expect(own).toContain('<option value="new">');

  const none = render(undefined);
  expect(none).toContain('<option value="new" selected="">');
  expect(none).not.toContain('value="current"');
});

test("General has no epics to choose", () => {
  const html = render(undefined, false);
  expect(html).toContain('<option value="none" selected="">No epic</option>');
  expect(html).not.toContain('value="new"');
});
