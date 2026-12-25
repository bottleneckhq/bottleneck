import { expect, test } from "vitest";

import { defaultWorktreeConfig, readWorktreeConfig } from "./worktrees.js";

test.each([null, "on", [], 1])("falls back to worktrees being off for %j", (value) => {
  expect(readWorktreeConfig(value)).toEqual(defaultWorktreeConfig);
});

test("keeps valid fields, trims text, and drops blank paths", () => {
  expect(
    readWorktreeConfig({
      enabled: true,
      copyFiles: [" .env ", "", 3],
      setupCommand: " pnpm install ",
      checkCommand: 5,
    }),
  ).toEqual({
    conventionalCommits: false,
    enabled: true,
    copyFiles: [".env"],
    setupCommand: "pnpm install",
    checkCommand: "",
    directories: {},
  });
});
