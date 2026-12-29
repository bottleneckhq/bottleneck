import { expect, test } from "vitest";

import { readChoice } from "./choice";

test("reads the saved project and view, ignoring anything else", () => {
  const choice = { projectId: "project", historyView: "local" };
  expect(readChoice(choice)).toEqual(choice);
  expect(readChoice({ projectId: 1, historyView: "other" })).toEqual({});
  for (const data of [null, "project", []]) expect(readChoice(data)).toEqual({});
});
