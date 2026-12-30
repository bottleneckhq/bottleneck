import type { WorkspaceState } from "#api";
import type { Run, Task } from "#schema";
import { expect, it } from "vitest";

import { agentOutcome, mergeOutcome, statusOutcome, taskToast } from "./task-toasts";

const review = { id: "abcd", title: "Check the redirect", status: "pending_approval" } as Task;
const merged = { phase: "merged", failedCheck: null, error: null } as WorkspaceState;

it("reports a merged task in Review as ready to verify", () => {
  expect(taskToast(mergeOutcome(review, review, merged))).toMatchObject({
    message: "Merged · Ready to verify",
    description: review.title,
    taskId: review.id,
  });
});

it("only reports Done when the merge changed the task to Done", () => {
  const done = { ...review, status: "done" } as const;
  expect(mergeOutcome(review, done, merged).action).toBe("moved to Done");
  expect(mergeOutcome(done, done, merged).action).toBe("merged");
  expect(mergeOutcome(review, review, merged, "QA").action).toBe("merged · Moved to QA");
  expect(mergeOutcome(review, review, { ...merged, error: "Could not merge" })).toMatchObject({
    action: "merge needs attention",
    attention: true,
  });
});

const working = { ...review, status: "working" } as Task;

it("names the switch that turns off each status and merge toast", () => {
  const done = { ...review, status: "done" } as const;
  expect(statusOutcome(review, { ...review, status: "queued" })?.kind).toBe("queued");
  expect(statusOutcome(review, working)?.kind).toBe("moved");
  expect(statusOutcome(review, done)?.kind).toBe("done");
  expect(mergeOutcome(review, done, merged).kind).toBe("done");
  expect(mergeOutcome(review, review, merged).kind).toBe("mergeCompleted");
  expect(mergeOutcome(review, done, merged, "Done").kind).toBe("mergeCompleted");
  expect(mergeOutcome(review, review, { ...merged, error: "No" }).kind).toBe("mergeAttention");
  expect(mergeOutcome(review, review, { ...merged, phase: "ready" }).kind).toBe("mergeEnded");
});

it("reports a finished agent as ready for review", () => {
  expect(taskToast(agentOutcome(working, review, undefined)!)).toEqual({
    kind: "workFinished",
    message: "Ready for review",
    description: review.title,
    taskId: review.id,
  });
  // A quick turn can start and finish between two refreshes.
  expect(agentOutcome({ ...review, status: "queued" }, review, undefined)).toBeDefined();
});

it.each([
  ["auth", "Needs sign-in"],
  ["permission", "Needs permission"],
  ["budget", "Needs a budget decision"],
  ["question", "Needs input"],
  [null, "Needs input"],
] as const)("asks for attention when an agent waits for %s", (needsInputReason, message) => {
  const waiting = { ...review, status: "needs_input", needsInputReason } as Task;
  // An agent waits for permission while it runs, and for anything else once it has stopped.
  const run = (
    needsInputReason === "permission"
      ? { status: "needs_input", exitReason: null }
      : { status: "exited", exitReason: "error" }
  ) as Run;
  expect(taskToast(agentOutcome(working, waiting, run)!)).toMatchObject({
    message,
    attention: true,
  });
});

it("stays silent unless an agent just stopped and left the task to the user", () => {
  const waiting = { ...review, status: "needs_input", needsInputReason: "question" } as Task;
  // Already shown, or new to the board.
  expect(agentOutcome(review, review, undefined)).toBeUndefined();
  expect(agentOutcome(undefined, review, undefined)).toBeUndefined();
  // Stopped by the user, or put back to work by a queued reply or the board.
  expect(agentOutcome(working, { ...review, status: "draft" }, undefined)).toBeUndefined();
  expect(agentOutcome(working, { ...review, status: "queued" }, undefined)).toBeUndefined();
  const run = (fields: Partial<Run>) => ({ status: "exited", ...fields }) as Run;
  // Cut short by a restart, which can leave the old process running.
  expect(agentOutcome(working, waiting, run({ exitReason: "crashed" }))).toBeUndefined();
  const orphan = run({ status: "needs_input", exitReason: null });
  expect(agentOutcome(working, waiting, orphan)).toBeUndefined();
  // Interrupted or closed by the user in a terminal.
  const interrupted = run({ origin: "external", exitReason: "cancelled" });
  expect(agentOutcome(working, waiting, interrupted)).toBeUndefined();
});

it("reports a terminal session that asks something, and a retry that can't start", () => {
  const waiting = { ...review, status: "needs_input", needsInputReason: "question" } as Task;
  const run = (fields: Partial<Run>) => ({ status: "exited", ...fields }) as Run;
  const asking = run({ origin: "external", status: "needs_input", exitReason: null });
  expect(agentOutcome(working, waiting, asking)).toBeDefined();
  const asked = run({ origin: "external", exitReason: "completed" });
  expect(agentOutcome(working, waiting, asked)).toBeDefined();
  const queued = { ...review, status: "queued" } as Task;
  expect(agentOutcome(queued, waiting, run({ exitReason: "crashed" }))).toBeDefined();
});

it("skips no-op moves", () => {
  expect(statusOutcome(review, review)).toBeUndefined();
});
