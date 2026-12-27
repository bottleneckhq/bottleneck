import { expect, test } from "vitest";

import { canSaveTaskEdits, formatAgo, taskPromptPreview, titleFromPrompt } from "./task-display";

const now = Date.UTC(2026, 11, 17, 12);
const minute = 60_000;

test("previews only prompt text beyond the title", () => {
  const firstLine = "Fix the draft shortcuts ".repeat(5).trim();
  const body = `${firstLine}\r\n\r\nKeep the existing queue behavior.`;
  expect(taskPromptPreview({ title: titleFromPrompt(body), body })).toBe(
    "Keep the existing queue behavior.",
  );
  expect(taskPromptPreview({ title: "Fix draft shortcuts", body: " Fix  draft shortcuts " })).toBe(
    "",
  );
  expect(taskPromptPreview({ title: "Keyboard shortcuts", body: "Keep the queue behavior." })).toBe(
    "Keep the queue behavior.",
  );
});

test("formats recent task activity as a compact age", () => {
  expect(formatAgo(now - 30_000, now)).toBe("just now");
  expect(formatAgo(now + 5_000, now)).toBe("just now");
  expect(formatAgo(now - 5 * minute, now)).toBe("5m ago");
  expect(formatAgo(now - 59 * minute, now)).toBe("59m ago");
  expect(formatAgo(now - 3 * 60 * minute, now)).toBe("3h ago");
  expect(formatAgo(now - 2 * 24 * 60 * minute, now)).toBe("2d ago");
  expect(formatAgo(now - 15 * 24 * 60 * minute, now)).toBe("2w ago");
});

test("falls back to a date for older activity", () => {
  const old = now - 60 * 24 * 60 * minute;
  expect(formatAgo(old, now)).toBe(
    new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(old),
  );
  expect(formatAgo(Date.UTC(2025, 0, 10, 12), now)).toContain("2025");
});

test("saves a new title on a task whose prompt is empty, but never clears a prompt", () => {
  expect(canSaveTaskEdits({ body: "" }, { title: "Renamed", body: "" })).toBe(true);
  expect(canSaveTaskEdits({ body: "" }, { title: " ", body: "" })).toBe(false);
  expect(canSaveTaskEdits({ body: "Prompt" }, { title: "Renamed", body: "Prompt" })).toBe(true);
  expect(canSaveTaskEdits({ body: "Prompt" }, { title: "", body: "Prompt" })).toBe(true);
  expect(canSaveTaskEdits({ body: "Prompt" }, { title: "Renamed", body: " " })).toBe(false);
});
