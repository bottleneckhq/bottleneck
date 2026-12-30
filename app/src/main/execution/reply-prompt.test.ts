import { expect, test } from "vitest";

import { replyPrompt } from "./reply-prompt.js";

test("quotes each cited passage and follows it with its comment", () => {
  const data = JSON.stringify({
    citations: [{ excerpt: "First line\nSecond line", comment: "Why?" }, { excerpt: "Other" }],
  });
  expect(replyPrompt("See below", data)).toBe(
    "See below\n\nI’m citing these passages from earlier replies in this conversation.\n\n> First line\n> Second line\n\nWhy?\n\n> Other",
  );
  expect(replyPrompt("Plain", "{}")).toBe("Plain");
});
