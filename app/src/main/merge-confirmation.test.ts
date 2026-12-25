import { expect, test, vi } from "vitest";

import type { MergeRequest } from "../shared/ipc.js";
import { createMergeConfirmation } from "./merge-confirmation.js";

const details = {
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
  expect(send).toHaveBeenCalledWith({ id, ...details });
  merges.answer(id + 1, { message: "Another request" });
  merges.answer(id, { message: "Renew sessions", edits: "combine" });
  expect(await answer).toEqual({ message: "Renew sessions", edits: "combine" });
});

test("ignores a choice it doesn't know", async () => {
  const { merges, answer, id } = ask();
  merges.answer(id, { message: "Renew sessions", edits: "overwrite" });
  expect(await answer).toEqual({ message: "Renew sessions" });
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
