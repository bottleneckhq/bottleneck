import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createTaskNote } from "./task-note";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const taskA = "0197a000-0000-7000-8000-000000000001";
const taskB = "0197a000-0000-7000-8000-000000000002";

function createStorage() {
  const values = new Map<string, unknown>();
  return {
    values,
    get: vi.fn(async (key: string) => values.get(key)),
    set: vi.fn(async (key: string, value: unknown) => void values.set(key, value)),
  };
}

function openPane(storage: ReturnType<typeof createStorage>, taskId: string) {
  let text = "";
  const showProblem = vi.fn();
  const note = createTaskNote(storage, taskId, {
    text: () => text,
    setText: (next) => {
      text = next;
    },
    showProblem,
  });
  return {
    note,
    showProblem,
    text: () => text,
    type(next: string) {
      text = next;
      note.edited();
    },
  };
}

test("keeps a separate note for each task and restores it in a new pane", async () => {
  const storage = createStorage();
  const first = openPane(storage, taskA);
  await first.note.load();
  first.type("Plan");
  await first.note.flush();

  const other = openPane(storage, taskB);
  await other.note.load();
  expect(other.text()).toBe("");
  const reopened = openPane(storage, taskA);
  await reopened.note.load();
  expect(reopened.text()).toBe("Plan");
});

test("saves once after a pause in typing, or at once when flushed", async () => {
  const storage = createStorage();
  const { note, type } = openPane(storage, taskA);
  await note.load();
  type("A");
  await vi.advanceTimersByTimeAsync(300);
  type("AB");
  await vi.advanceTimersByTimeAsync(300);
  expect(storage.set).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(300);
  expect(storage.set.mock.calls).toEqual([[`task.${taskA}`, "AB"]]);

  type("ABC");
  void note.flush();
  expect(storage.set).toHaveBeenLastCalledWith(`task.${taskA}`, "ABC");
  await vi.runAllTimersAsync();
  expect(storage.set).toHaveBeenCalledTimes(2);
});

test("never saves over a note it could not read", async () => {
  const storage = createStorage();
  storage.get.mockRejectedValueOnce(new Error("Busy"));
  const { note } = openPane(storage, taskA);
  await expect(note.load()).rejects.toThrow("Busy");
  await note.flush();
  expect(storage.set).not.toHaveBeenCalled();
});

test("picks up another pane's changes, and asks when both changed", async () => {
  const storage = createStorage();
  const first = openPane(storage, taskA);
  const second = openPane(storage, taskA);
  await first.note.load();
  await second.note.load();
  first.type("One");
  await first.note.flush();
  await second.note.load();
  expect(second.text()).toBe("One");

  second.type("Mine");
  first.type("Theirs");
  await first.note.flush();
  await second.note.load();
  expect(second.showProblem).toHaveBeenLastCalledWith(expect.objectContaining({ conflict: true }));
  await second.note.flush();
  expect(storage.values.get(`task.${taskA}`)).toBe("Theirs");
  await second.note.keepMine();
  expect(storage.values.get(`task.${taskA}`)).toBe("Mine");
});
