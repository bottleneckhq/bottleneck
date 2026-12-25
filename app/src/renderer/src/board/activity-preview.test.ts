import type { ExecutionState } from "#api";
import type { Event } from "#schema";
import { beforeEach, expect, test, vi } from "vitest";

import { api } from "../api";
import { readActivityPreview } from "./activity-preview";

vi.mock("../api", () => ({ api: { call: vi.fn() } }));

const call = vi.mocked(api.call);
const working = {
  taskId: "task",
  runId: "run",
  kind: "working",
  key: "working:run",
  live: true,
} as const;

function event(id: string, kind: string, message: string, runId: string | null = "run"): Event {
  return {
    id,
    kind,
    message,
    runId,
    taskId: working.taskId,
    deviceId: "device",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    data: {},
  };
}

const execution: ExecutionState = {
  taskId: working.taskId,
  runId: working.runId,
  provider: "claude",
  selectedMode: "default",
  effectiveMode: "default",
  pendingMode: null,
  sandboxEnabled: true,
  modes: [],
  requests: [],
};

beforeEach(() => call.mockReset());

test("finds the latest current-run message behind noisy tool events and resumes from the cursor", async () => {
  call
    .mockResolvedValueOnce({
      events: Array.from({ length: 50 }, (_, index) =>
        event(`log-${index}`, "agent.command", "Noisy output"),
      ),
    })
    .mockResolvedValueOnce({
      events: [event("update", "agent.message", "**Tests pass.**")],
    })
    .mockResolvedValueOnce({ events: [] });
  const first = await readActivityPreview(working);
  expect(first).toEqual({ text: "Tests pass.", newestEventId: "log-0" });
  expect(call).toHaveBeenNthCalledWith(
    2,
    "events.list",
    expect.objectContaining({ afterId: "run", beforeId: "log-49" }),
  );
  expect(await readActivityPreview(working, first)).toEqual(first);
  expect(call).toHaveBeenLastCalledWith(
    "events.list",
    expect.objectContaining({ afterId: "log-0" }),
  );
});

test("keeps a completed result after later task changes", async () => {
  call.mockResolvedValueOnce({
    events: [
      event("move", "task.status_changed", "Moved to done", null),
      event("error", "run.exited", "Later failure", "another-run"),
      event("finish", "run.exited", "Updated the task cards."),
    ],
  });
  expect(await readActivityPreview({ ...working, kind: "result", live: false })).toMatchObject({
    text: "Updated the task cards.",
  });
});

test("surfaces a pending question and clears it when it expires", async () => {
  call
    .mockResolvedValueOnce({
      ...execution,
      requests: [
        {
          id: "request",
          runId: working.runId,
          kind: "question",
          title: "Question",
          detail: "",
          canAllow: true,
          createdAt: 1,
          questions: [
            {
              id: "branch",
              header: "Branch",
              question: "Which branch?",
              options: [],
              multiSelect: false,
              allowsOther: true,
              secret: false,
            },
          ],
        },
      ],
    })
    .mockResolvedValueOnce(execution)
    .mockResolvedValueOnce({
      events: [event("wait", "task.status_changed", "Moved to needs input", null)],
    });
  // A paused question has no live run but is still shown.
  const blocked = { ...working, kind: "needs_input", live: false } as const;
  const question = await readActivityPreview(blocked);
  expect(question).toEqual({ text: "Which branch?", question: true });
  expect(await readActivityPreview(blocked, question)).toMatchObject({ text: "" });
});
