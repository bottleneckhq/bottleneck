import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { TaskReply } from "./TaskReply";

const props = {
  value: "Please adjust the output.",
  onChange: vi.fn(),
  onSend: vi.fn(),
  disabled: false,
};

test.each(["pending_approval", "needs_input", "done"] as const)(
  "offers a separate message composer in %s",
  (status) => {
    const html = renderToStaticMarkup(createElement(TaskReply, { ...props, status }));
    expect(html).toContain('aria-label="Reply to the agent"');
    expect(html).toContain("Please adjust the output.");
    expect(html).toMatch(/<button[^>]*>Send<\/button>/);
    expect(html).not.toContain("Retry prompt");
  },
);

test.each(["working", "queued"] as const)("keeps Send and offers a stop button in %s", (status) => {
  const html = renderToStaticMarkup(
    createElement(TaskReply, { ...props, status, onStop: vi.fn() }),
  );
  expect(html).toMatch(/<button[^>]*>Send<\/button>/);
  expect(html).toMatch(/<button[^>]*aria-label="Stop task"/);
  expect(html).not.toContain("Add follow-up");
});

test.each([
  [true, "Pause and answer later"],
  [false, "Stop task"],
])("labels the stop button for a question when pausable is %s", (pausable, label) => {
  const html = renderToStaticMarkup(
    createElement(TaskReply, {
      ...props,
      status: "working",
      onStop: vi.fn(),
      answering: { agent: "Claude", ready: false, pausable },
    }),
  );
  expect(html).toContain(`aria-label="${label}"`);
});

test("starts at an automatic height with a labeled resize handle", () => {
  const html = renderToStaticMarkup(createElement(TaskReply, { ...props, status: "done" }));
  expect(html).toMatch(/role="separator"[^>]*aria-label="Resize reply box"/);
  expect(html).toContain('aria-valuetext="Automatic"');
  expect(html).not.toContain("data-resized");
});

test.each(["", "   "])("blocks empty replies", (value) => {
  const html = renderToStaticMarkup(createElement(TaskReply, { ...props, status: "done", value }));
  expect(html).toMatch(/<button[^>]*disabled/);
});

test("each reply input has its own id when several tasks share the screen", () => {
  const html = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(TaskReply, { ...props, status: "working" }),
      createElement(TaskReply, { ...props, status: "done" }),
    ),
  );
  const ids = [...html.matchAll(/<textarea[^>]*id="([^"]+)"/g)].map((match) => match[1]);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
  expect(html).not.toContain("<label");
});

test("uses autocomplete in replies without placing the original prompt in the reply field", () => {
  const html = renderToStaticMarkup(
    createElement(TaskReply, {
      ...props,
      status: "pending_approval",
      shortcuts: {
        value: {
          body: "Original task intent",
          projectId: "project",
          provider: "codex",
          model: "",
          effortLevel: "high",
        },
        projects: [],
        defaults: { provider: "codex", model: null, effortLevel: null },
        rules: { inheritDefaults: false },
        onChange: vi.fn(),
      },
    }),
  );
  expect(html).toContain('aria-autocomplete="list"');
  expect(html).toContain(props.value);
  expect(html).not.toContain("Original task intent");
  expect(html).toContain("high");
});
