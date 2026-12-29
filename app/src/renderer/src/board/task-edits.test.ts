import { createClient, type ApiRequest } from "#api";
import { uuidv7, type Task } from "#schema";
import { expect, test, vi } from "vitest";

import {
  draftTitle,
  followTask,
  promptDraftFor,
  saveTaskEdits,
  type TaskEdits,
} from "./task-edits";

const record = { createdAt: 1000, updatedAt: 1000, deletedAt: null, deviceId: uuidv7() };
const task: Task = {
  ...record,
  id: uuidv7(),
  projectId: uuidv7(),
  title: "Title",
  body: "Prompt",
  status: "draft",
  needsInputReason: null,
  provider: "codex",
  model: null,
  effortLevel: null,
  tags: [],
};
const image = { id: uuidv7(), filename: "a.png", mediaType: "image/png", dataBase64: "AAAA" };
const edits = (changes: Partial<TaskEdits> = {}): TaskEdits => ({
  title: task.title,
  draft: promptDraftFor(task),
  images: [],
  epic: undefined,
  mode: null,
  ...changes,
});

function setup(fail?: string) {
  const calls: Pick<ApiRequest, "operation" | "input">[] = [];
  let current = task;
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async ({ operation, input }) => {
      calls.push({ operation, input });
      if (operation === fail) throw new Error("failed");
      const fields = input as Record<string, unknown>;
      if (operation === "epics.create")
        return { epic: { ...record, id: uuidv7(), body: "", ...fields } };
      const known = Object.entries(fields).filter(([key]) => key in task);
      current = { ...current, ...Object.fromEntries(known) };
      return { task: current };
    },
  });
  return { client, calls };
}

test("writes only the edited fields, and nothing when there are none", async () => {
  const { client, calls } = setup();
  expect(await saveTaskEdits(client, task, edits())).toBe(task);
  expect(calls).toEqual([]);
  const saved = await saveTaskEdits(client, task, edits({ title: "Renamed " }));
  expect(saved.title).toBe("Renamed");
  expect(calls).toEqual([{ operation: "tasks.update", input: { id: task.id, title: "Renamed" } }]);
});

test("saves a cleared prompt and never a blank title", async () => {
  const { client } = setup();
  const saved = await saveTaskEdits(
    client,
    task,
    edits({ title: " ", draft: { ...promptDraftFor(task), body: "" } }),
  );
  expect(saved).toMatchObject({ title: "Title", body: "" });
  expect(draftTitle(task, "", "From the prompt")).toBe("From the prompt");
});

test("leaves an epic before changing projects", async () => {
  const { client, calls } = setup();
  const projectId = uuidv7();
  await saveTaskEdits(
    client,
    { ...task, epicId: uuidv7() },
    edits({ draft: { ...promptDraftFor(task), projectId }, epic: null }),
  );
  expect(calls.map(({ operation }) => operation)).toEqual(["epics.setTask", "tasks.update"]);
});

test("reports images and epics already saved when a later step fails", async () => {
  const { client } = setup("epics.setTask");
  const imagesSaved = vi.fn();
  const epicCreated = vi.fn();
  await expect(
    saveTaskEdits(
      client,
      task,
      edits({ images: [image] as never, epic: { projectId: task.projectId, title: "Launch" } }),
      { imagesSaved, epicCreated },
    ),
  ).rejects.toThrow();
  expect(imagesSaved).toHaveBeenCalledOnce();
  expect(epicCreated).toHaveBeenCalledWith(
    expect.objectContaining({ id: expect.any(String), title: "Launch" }),
  );
});

test("follows changes made elsewhere without undoing edits here", () => {
  const draft = { ...promptDraftFor(task), body: "Edited" };
  const next = followTask(draft, task, { ...task, body: "Other", model: "exact" });
  expect(next).toEqual({ ...draft, model: "exact" });
});
