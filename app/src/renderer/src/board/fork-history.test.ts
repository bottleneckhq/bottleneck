import { GENERAL_PROJECT_ID, uuidv7, type Event, type Task } from "#schema";
import { beforeEach, expect, test, vi } from "vitest";

import { api } from "../api";
import { readForkHistory } from "./fork-history";

vi.mock("../api", () => ({ api: { call: vi.fn() } }));

const call = vi.mocked(api.call);
const deviceId = uuidv7();

function task(id: string, body: string, forkedFrom?: Task["forkedFrom"]): Task {
  return {
    id,
    body,
    projectId: GENERAL_PROJECT_ID,
    title: "Source task",
    status: "pending_approval",
    needsInputReason: null,
    provider: "codex",
    model: null,
    effortLevel: null,
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    deviceId,
    ...(forkedFrom && { forkedFrom }),
  };
}

function event(taskId: string, kind: string, message: string, runId: string | null = null): Event {
  return {
    id: uuidv7(),
    kind,
    message,
    runId,
    taskId,
    deviceId,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    data: {},
  };
}

beforeEach(() => call.mockReset());

test("loads a fork of a fork up to each response, including across pages", async () => {
  const rootId = uuidv7();
  const forkId = uuidv7();
  const runId = uuidv7();
  const firstPage = [
    event(rootId, "run.started", "", runId),
    ...Array.from({ length: 99 }, () => event(rootId, "agent.command", "Tool output", runId)),
  ];
  const answer = event(rootId, "user.answer", "Yes", runId);
  const queued = event(rootId, "user.message", "For the next turn");
  const rootResponse = event(rootId, "run.exited", "Root response", runId);
  const laterReply = event(rootId, "user.message", "After the fork");
  const forkResponse = event(forkId, "run.exited", "Fork response", uuidv7());
  const root = { taskId: rootId, eventId: rootResponse.id };

  call
    .mockResolvedValueOnce({ task: task(forkId, "First fork prompt", root) })
    .mockResolvedValueOnce({ events: [forkResponse] })
    .mockResolvedValueOnce({ task: task(rootId, "Original prompt") })
    .mockResolvedValueOnce({ events: firstPage })
    .mockResolvedValueOnce({ events: [answer, queued, rootResponse, laterReply] });

  const history = await readForkHistory(
    { taskId: forkId, eventId: forkResponse.id },
    new AbortController().signal,
  );

  expect(history.incomplete).toBe(false);
  expect(history.segments.map(({ task }) => task.body)).toEqual([
    "Original prompt",
    "First fork prompt",
  ]);
  expect(history.segments.map(({ turns }) => turns.flatMap(({ events }) => events))).toEqual([
    [answer, rootResponse],
    [forkResponse],
  ]);
  expect(history.segments.flatMap(({ turns }) => turns.flatMap(({ prompts }) => prompts))).toEqual(
    [],
  );
  expect(call).toHaveBeenLastCalledWith("events.list", {
    taskId: rootId,
    limit: 100,
    afterId: firstPage.at(-1)!.id,
  });
});

test("keeps the available history when an ancestor cannot be opened", async () => {
  const taskId = uuidv7();
  const response = event(taskId, "run.exited", "Available response", uuidv7());
  call
    .mockResolvedValueOnce({
      task: task(taskId, "Available prompt", { taskId: uuidv7(), eventId: uuidv7() }),
    })
    .mockResolvedValueOnce({ events: [response] })
    .mockRejectedValueOnce(new Error("not_found"));

  const history = await readForkHistory(
    { taskId, eventId: response.id },
    new AbortController().signal,
  );

  expect(history.incomplete).toBe(true);
  expect(history.segments).toHaveLength(1);
  expect(history.segments[0]?.turns[0]?.events).toEqual([response]);
});
