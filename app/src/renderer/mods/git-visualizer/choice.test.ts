import { expect, test } from "vitest";

import { readChoice } from "./choice";

test("reads the saved project, repository and view, ignoring anything else", () => {
  const choice = { projectId: "project", directory: "api", historyView: "local" };
  expect(readChoice(choice)).toEqual(choice);
  expect(readChoice({ projectId: 1, directory: null, historyView: "other" })).toEqual({});
  for (const data of [null, "project", []]) expect(readChoice(data)).toEqual({});
});
