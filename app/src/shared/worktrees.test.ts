import { expect, test } from "vitest";

import {
  defaultWorktreeConfig,
  directoryBranch,
  epicBranchName,
  epicBranchPatternError,
  readWorktreeConfig,
} from "./worktrees.js";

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
    conventionalBranches: false,
    epicBranchPattern: "",
    enabled: true,
    copyFiles: [".env"],
    setupCommand: "pnpm install",
    checkCommand: "",
    directories: {},
  });
});

test("names epic branches from a pattern that contains the title", () => {
  expect(epicBranchName("nick/{title}", "New checkout: Phase 2!")).toBe(
    "nick/new-checkout-phase-2",
  );
  expect(epicBranchName("epic/{title}", "検索")).toBe("epic/epic");
  expect(epicBranchName("", "New checkout")).toBe("");
  for (const pattern of ["", "epic/{title}", " feature/{title}-epic "])
    expect(epicBranchPatternError(pattern)).toBeNull();
  for (const pattern of ["epic", "bottleneck/{title}", "my epic/{title}", "/{title}", "a..{title}"])
    expect(epicBranchPatternError(pattern)).not.toBeNull();
  expect(readWorktreeConfig({ epicBranchPattern: "epic" }).epicBranchPattern).toBe("");
});

test("reads each extra directory's default branch by its folder name", () => {
  const config = readWorktreeConfig({
    directories: { api: { defaultBranch: " main " }, web: { setupCommand: "make" } },
  });
  expect(directoryBranch(config, "api")).toBe("main");
  for (const name of ["web", "docs", "toString"]) expect(directoryBranch(config, name)).toBeNull();
});
