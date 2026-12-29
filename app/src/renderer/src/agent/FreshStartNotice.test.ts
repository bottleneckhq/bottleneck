import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { FreshStartNotice, type ContextChoice } from "./FreshStartNotice";

const render = (choice: ContextChoice | null, cold: boolean) =>
  renderToStaticMarkup(
    createElement(FreshStartNotice, { choice, cold, contextTokens: 56_400, onChange: () => {} }),
  );

test("says nothing while the next message simply continues", () => {
  expect(render(null, false)).toBe("");
});

test("offers the full context when the next message would start fresh", () => {
  expect(render(null, true)).toContain("56.4K tokens");
  expect(render(null, true)).toContain("Keep full context");
  expect(render("full", true)).toContain("Start fresh");
});

test("a chosen new topic can be cancelled", () => {
  expect(render("new", false)).toContain("starts a new topic");
  expect(render("new", true)).toContain("Cancel");
});
