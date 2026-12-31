import { expect, test } from "vitest";

import { conventionalBranch } from "./task-branch.js";

test.each([
  ["Lets add a projects tab", "feature/add-a-projects-tab-1a2b3c4d"],
  ["Please fix the login redirect", "bugfix/fix-the-login-redirect-1a2b3c4d"],
  ["The app crashes on launch", "bugfix/the-app-crashes-on-launch-1a2b3c4d"],
  ["Refactor the bug report form", "chore/refactor-the-bug-report-form-1a2b3c4d"],
  ["docs(api): describe paging", "chore/describe-paging-1a2b3c4d"],
  ["hotfix: restore sign-in", "hotfix/restore-sign-in-1a2b3c4d"],
  ["検索", "feature/task-1a2b3c4d"],
])("names the branch for %j", (title, branch) => {
  expect(conventionalBranch({ id: "019b0000-0000-7000-8000-00001a2b3c4d", title, body: "" })).toBe(
    branch,
  );
});
