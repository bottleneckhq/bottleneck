import { expect, test } from "vitest";

import { cleanCommitMessage, fallbackCommitMessage, splitCommitMessage } from "./commit-message.js";

test.each([
  ["Done.\n\nCommit: Add a merge dialog", "Done.", "Add a merge dialog"],
  ["Done.\nCommit:  Add a merge dialog \n\n", "Done.", "Add a merge dialog"],
  ["Done.\n\n`Commit: Add a merge dialog`", "Done.", "Add a merge dialog"],
  ["Done.\n\n**Commit:** `Add a merge dialog`", "Done.", "Add a merge dialog"],
  ["Done.\n\n**Commit**: Add a merge dialog", "Done.", "Add a merge dialog"],
  ["Done.\n\nCommit: Replace `a` with `b`", "Done.", "Replace `a` with `b`"],
  ["Done.\n\nCommit: `a` replaces `b`", "Done.", "`a` replaces `b`"],
  // The reply would otherwise be empty.
  ["Commit: Add a merge dialog", "Commit: Add a merge dialog", "Add a merge dialog"],
])("reads the commit line at the end of %j", (reply, text, commitMessage) => {
  expect(splitCommitMessage(reply)).toEqual({ text, commitMessage });
});

test.each([
  "Done.\n",
  "Commit: first\n\nThen more text.",
  "Done.\nCommit:",
  "I will commit: soon",
  "",
])("leaves %j alone", (reply) => {
  expect(splitCommitMessage(reply)).toEqual({ text: reply, commitMessage: null });
});

test("a commit message is one line of limited length", () => {
  expect(cleanCommitMessage("  Fix\n the\tlogin ")).toBe("Fix the login");
  expect(cleanCommitMessage("x".repeat(500))).toHaveLength(200);
});

test.each([
  ["Fix the login", "Fix the login"],
  [
    'Lets compact the "+ Project" and "+ Task" buttons into icons.',
    'Compact the "+ Project" and "+ Task" buttons into icons',
  ],
  ["Please, can you fix the login?", "Fix the login?"],
  [
    "We need to improve the workspace component we just built. The bar at the top is too tall.",
    "Improve the workspace component we just built",
  ],
  [
    "Workspaces should let you click and drag the borders of a split pane to adjust the size",
    "Workspaces should let you click and drag the borders of a split pane to…",
  ],
  ["Support names, e.g. this one", "Support names, e.g. this one"],
  ["Please", "Please"],
])("names a merge from the prompt %j", (prompt, expected) => {
  const title = prompt.length > 80 ? `${prompt.slice(0, 77)}...` : prompt;
  expect(fallbackCommitMessage({ title, body: `${prompt}\nMore detail.` })).toBe(expected);
  expect(expected.length).toBeLessThanOrEqual(72);
});

test("a title the user changed wins over the prompt, and unbroken text is still shortened", () => {
  expect(fallbackCommitMessage({ title: "Renamed", body: "Something else" })).toBe("Renamed");
  expect(fallbackCommitMessage({ title: "x".repeat(90), body: "" })).toBe(`X${"x".repeat(70)}…`);
});
