import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type { SwitchOptions } from "../../../shared/agent-switch";
import { costText, SwitchContextFields, SwitchContextLine } from "./SwitchContext";

const options: SwitchOptions = {
  choices: [
    { context: "full", uncachedTokens: 150_000, cachedTokens: 0, costUsd: 1.2 },
    { context: "summary", uncachedTokens: 3_000, cachedTokens: 150_000, costUsd: 0.07 },
    { context: "new", uncachedTokens: 2_800, cachedTokens: 0, costUsd: 0.004 },
  ],
  preselected: "summary",
  saved: null,
  earlierSession: false,
};
const props = {
  options,
  value: "summary",
  from: "claude",
  to: "codex",
  onChange: vi.fn(),
} as const;

test("each choice shows what it costs and what it leaves out", () => {
  const html = renderToStaticMarkup(createElement(SwitchContextFields, props));
  expect(html).toContain("150K tokens · $1.20");
  expect(html).toContain("3K tokens + 150K cached · $0.07");
  expect(html).toContain("2.8K tokens · &lt;$0.01");
  expect(html).toContain("Claude writes a handoff note.");
  expect(html).toMatch(/<input[^>]*checked=""[^>]*value="summary"/);
});

test("continuing an earlier session is named for its agent", () => {
  const html = renderToStaticMarkup(
    createElement(SwitchContextFields, { ...props, options: { ...options, earlierSession: true } }),
  );
  expect(html).toContain("Continue Codex’s earlier session");
  expect(html).not.toContain("Keep everything");
});

test("the line above the reply says what the next message does", () => {
  const html = renderToStaticMarkup(
    createElement(SwitchContextLine, { ...props, model: "Codex Sol" }),
  );
  expect(html).toContain("Your next message moves this task to Codex Sol.");
  expect(html).toMatch(/<option value="summary" selected="">Summarize first/);
});

test("unknown sizes and prices are left out rather than guessed", () => {
  const unknown = {
    context: "full",
    uncachedTokens: null,
    cachedTokens: 0,
    costUsd: null,
  } as const;
  expect(costText(unknown)).toBe("Size unknown");
  expect(costText({ ...unknown, uncachedTokens: 9_000 })).toBe("9K tokens");
});
