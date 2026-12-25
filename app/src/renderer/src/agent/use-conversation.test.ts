import type { Task } from "#schema";
import { expect, test } from "vitest";

import { hasUnread } from "./use-conversation";

const task = (status: Task["status"], updatedAt = 10) => ({ status, updatedAt }) as Task;

test("a reply, question, or failure is unread until seen", () => {
  expect(hasUnread(task("pending_approval"), null)).toBe(true);
  expect(hasUnread(task("needs_input"), 9)).toBe(true);
  expect(hasUnread(task("pending_approval"), 10)).toBe(false);
});

test("nothing is unread while the agent works, or before a conversation", () => {
  expect(hasUnread(task("working"), null)).toBe(false);
  expect(hasUnread(task("queued"), null)).toBe(false);
  expect(hasUnread(task("draft"), null)).toBe(false);
  expect(hasUnread(null, null)).toBe(false);
});
