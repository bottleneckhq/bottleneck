import { createClient, operations, type ApiRequest } from "#api";
import { uuidv7 } from "#schema";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createReplyDrafts, hasReplyContent } from "./reply-draft";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const taskId = uuidv7();
const image = { id: uuidv7(), filename: "shot.png", mediaType: "image/png", byteSize: 12 } as const;

/** Settings that outlive a store, so a second store behaves like a restarted app. */
function setup(beforeRequest = async (_request: ApiRequest) => {}) {
  const saved = new Map<string, unknown>();
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (request) => {
      await beforeRequest(request);
      const update = request.operation === "settings.update";
      const input = update
        ? operations["settings.update"].input.parse(request.input)
        : { ...operations["settings.get"].input.parse(request.input), value: null };
      if (update) saved.set(input.key, input.value);
      if (!saved.has(input.key)) return { setting: null };
      return {
        setting: {
          ...input,
          value: saved.get(input.key),
          id: uuidv7(),
          deviceId: uuidv7(),
          createdAt: 1,
          updatedAt: 1,
          deletedAt: null,
        },
      };
    },
  });
  return { saved, open: () => createReplyDrafts(client) };
}

test("restores an unsent reply and its images after closing the task and restarting", async () => {
  const { open } = setup();
  const drafts = open();
  drafts.update(taskId, () => ({ body: "Half a thought\n  ", attachments: [image] }));
  await drafts.flush(taskId);

  const restarted = open();
  await restarted.load(taskId);
  expect(restarted.get(taskId)).toEqual({
    body: "Half a thought\n  ",
    attachments: [image],
    comments: [],
    citations: [],
    error: null,
  });
  const other = uuidv7();
  await restarted.load(other);
  expect(restarted.get(other).body).toBe("");
});

test("saves a pause in typing once, with the latest text", async () => {
  const { saved, open } = setup();
  const drafts = open();
  drafts.update(taskId, (current) => ({ ...current, body: "a" }));
  await vi.advanceTimersByTimeAsync(400);
  drafts.update(taskId, (current) => ({ ...current, body: "ab" }));
  await vi.advanceTimersByTimeAsync(499);
  expect(saved.size).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  expect([...saved]).toEqual([
    [`ui.taskReply.${taskId}`, { body: "ab", attachments: [], comments: [], citations: [] }],
  ]);
});

test("a sent reply clears at once for every open view and does not come back", async () => {
  const { open } = setup();
  const drafts = open();
  const listener = vi.fn();
  drafts.subscribe(listener);
  drafts.update(taskId, () => ({ body: "Send me", attachments: [] }));
  drafts.update(taskId, () => ({ body: "", attachments: [] }));
  expect(listener).toHaveBeenCalledTimes(2);
  expect(drafts.get(taskId).body).toBe("");
  await vi.advanceTimersByTimeAsync(0);

  const restarted = open();
  await restarted.load(taskId);
  expect(restarted.get(taskId)).toEqual({
    body: "",
    attachments: [],
    comments: [],
    citations: [],
    error: null,
  });
});

test("keeps text typed before the saved reply arrives", async () => {
  const { saved, open } = setup();
  saved.set(`ui.taskReply.${taskId}`, { body: "Older", attachments: [] });
  const drafts = open();
  const loading = drafts.load(taskId);
  drafts.update(taskId, (current) => ({ ...current, body: "Newer" }));
  await loading;
  expect(drafts.get(taskId).body).toBe("Newer");
});

test("a failed save keeps the text, reports the error, and recovers on the next edit", async () => {
  let fail = true;
  const { open } = setup(async () => {
    if (fail) throw new Error("Disk unavailable");
  });
  const drafts = open();
  drafts.update(taskId, () => ({ body: "Keep me", attachments: [] }));
  await drafts.flush(taskId);
  expect(drafts.get(taskId)).toMatchObject({
    body: "Keep me",
    error: expect.objectContaining({ message: "Disk unavailable" }),
  });
  fail = false;
  drafts.update(taskId, () => ({ body: "Keep me too", attachments: [] }));
  await drafts.flush(taskId);
  expect(drafts.get(taskId)).toMatchObject({ body: "Keep me too", error: null });
});

test("a failed load can be retried, and malformed settings read as empty", async () => {
  let fail = true;
  const { saved, open } = setup(async () => {
    if (fail) throw new Error("Disk unavailable");
  });
  saved.set(`ui.taskReply.${taskId}`, { body: "Saved", attachments: ["bad"] });
  const drafts = open();
  await drafts.load(taskId);
  expect(drafts.get(taskId).error).not.toBeNull();
  fail = false;
  await drafts.load(taskId);
  expect(drafts.get(taskId)).toEqual({
    body: "Saved",
    attachments: [],
    comments: [],
    citations: [],
    error: null,
  });

  saved.set(`ui.taskReply.${taskId}`, [42]);
  const malformed = open();
  await malformed.load(taskId);
  expect(malformed.get(taskId)).toEqual({
    body: "",
    attachments: [],
    comments: [],
    citations: [],
    error: null,
  });
});

test("saves citations with the reply and restores a comment as typed", async () => {
  const value = {
    body: "",
    attachments: [],
    comments: [],
    citations: [{ id: "one", excerpt: "Cited", comment: "why " }, { excerpt: "No id" }],
  };
  const drafts = createReplyDrafts({ call: async () => ({ setting: { value } }) } as never);
  await drafts.load("task");
  expect(drafts.get("task").citations).toEqual([{ id: "one", excerpt: "Cited", comment: "why " }]);
  expect(hasReplyContent(drafts.get("task"))).toBe(true);
});
