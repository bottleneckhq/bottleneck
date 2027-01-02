import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type { TerminalTracking } from "../../../shared/ipc";
import { TerminalTrackingCard } from "./TerminalTrackingSettings";

const render = (tracking: TerminalTracking | null) =>
  renderToStaticMarkup(
    createElement(TerminalTrackingCard, { tracking, changing: false, onChange: vi.fn() }),
  );
const input = (html: string) => /<input[^>]*>/.exec(html)![0];

test("shows whether tracking is on", () => {
  expect(input(render({ enabled: true, blocked: null }))).toContain("checked");
  expect(input(render({ enabled: false, blocked: null }))).not.toMatch(/checked|disabled/);
  expect(input(render(null))).toContain("disabled");
});

test("without Go, explains why it is off and where to get it", () => {
  const html = render({
    enabled: false,
    blocked: {
      reason: "Needs Go to build the command-line tool.",
      help: { label: "Install Go", url: "https://go.dev/dl/" },
    },
  });
  expect(input(html)).toContain("disabled");
  expect(html).toContain("Needs Go to build the command-line tool.");
  expect(html).toContain('href="https://go.dev/dl/"');
});
