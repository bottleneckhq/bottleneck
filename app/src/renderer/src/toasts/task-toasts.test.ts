import type { WorkspaceState } from "#api";
import type { Task } from "#schema";
import { expect, it } from "vitest";

import { mergeOutcome, statusOutcome, taskToast } from "./task-toasts";

const review = { id: "abcd", title: "Check the redirect", status: "pending_approval" } as Task;
const merged = { phase: "merged", failedCheck: null, error: null } as WorkspaceState;

it("reports a merged task in Review as ready to verify", () => {
  expect(taskToast(mergeOutcome(review, review, merged))).toMatchObject({
    message: "Task 143981 merged · Ready to verify",
    description: review.title,
    taskId: review.id,
  });
});

it("only reports Done when the merge changed the task to Done", () => {
  const done = { ...review, status: "done" } as const;
  expect(mergeOutcome(review, done, merged).action).toBe("moved to Done");
  expect(mergeOutcome(done, done, merged).action).toBe("merged");
  expect(mergeOutcome(review, review, { ...merged, error: "Could not merge" })).toMatchObject({
    action: "merge needs attention",
    attention: true,
  });
});

it("skips no-op moves and omits Open task after archive", () => {
  expect(statusOutcome(review, review)).toBeUndefined();
  expect(taskToast({ task: review, action: "archived", archived: true })).not.toHaveProperty(
    "taskId",
  );
});
