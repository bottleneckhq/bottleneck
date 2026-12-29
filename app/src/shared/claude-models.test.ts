import { expect, test } from "vitest";

import { recachesOnEffortChange } from "./claude-models.js";

test.each([
  ["claude-opus-5-6", false],
  ["claude-opus-5-5", false],
  ["claude-opus-5", true],
  ["claude-opus-4-8", true],
  ["claude-fable-5-1", false],
  ["claude-fable-5", true],
  ["claude-sonnet-5", true],
  ["claude-sonnet-5-6", false],
  ["claude-haiku-4-5-20251001", true],
  ["claude-haiku-5-5", false],
  ["opus", false],
  ["custom-deployment", false],
])("%s recaches when its effort changes: %s", (model, recaches) => {
  expect(recachesOnEffortChange(model)).toBe(recaches);
});
