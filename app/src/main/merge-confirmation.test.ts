import { expect, test, vi } from "vitest";

import type { MergeRequest } from "../shared/ipc.js";
import { createMergeConfirmation } from "./merge-confirmation.js";

const details = {
  taskId: "task",
  title: "Fix login",
  target: "main",
  projectPath: "/repo",
  checkCommand: "",
  message: "Fix the login",
  conflicts: ["src/login.ts"],
  directories: [],
};

function ask() {
  const merges = createMergeConfirmation();
  const send = vi.fn<(request: MergeRequest) => void>();
  const answer = merges.ask(details, send);
  return { merges, send, answer, id: send.mock.calls[0]![0].id };
}

test("shows the merge and resolves with the approval", async () => {
  const { merges, send, answer, id } = ask();
  const shown = Object.fromEntries(Object.entries(details).filter(([key]) => key !== "taskId"));
  expect(send).toHaveBeenCalledWith({ id, ...shown, agent: null });
  merges.answer(id + 1, { message: "Another request" });
  merges.answer(id, { message: "Renew sessions", edits: "combine" });
  expect(await answer).toEqual({ message: "Renew sessions", edits: "combine" });
});

test("ignores a choice it doesn't know", async () => {
  const { merges, answer, id } = ask();
  merges.answer(id, { message: "Renew sessions", edits: "overwrite" });
  expect(await answer).toEqual({ message: "Renew sessions" });
});

test("passes on how to run the resolving turn only when it is well formed", async () => {
  const resolve = { newSession: true, model: "claude-haiku-5-5", effort: null };
  const first = ask();
  first.merges.answer(first.id, { message: "Go", resolve });
  expect(await first.answer).toEqual({ message: "Go", resolve });
  const second = ask();
  second.merges.answer(second.id, { message: "Go", resolve: { ...resolve, model: 3 } });
  expect(await second.answer).toEqual({ message: "Go" });
});

test.each([null, undefined, true, 3, "Renew sessions", { message: 3 }, { edits: "combine" }])(
  "treats %j as a cancelled merge",
  async (value) => {
    const { merges, answer, id } = ask();
    merges.answer(id, value);
    expect(await answer).toBeNull();
  },
);

test("cancels when the window goes away, and ignores a late answer", async () => {
  const { merges, answer, id } = ask();
  merges.cancel();
  expect(await answer).toBeNull();
  const next = merges.ask(details, () => {});
  merges.answer(id, { message: "Too late" });
  merges.answer(id + 1, { message: "In time" });
  expect(await next).toEqual({ message: "In time" });
});
