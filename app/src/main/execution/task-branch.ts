import type { Task } from "#schema";

import { slug } from "../../shared/worktrees.js";
import { fallbackCommitMessage } from "./commit-message.js";

/** The branch type for each Conventional Commits type a prompt can start with. */
const types: Record<string, string> = {
  feat: "feature",
  feature: "feature",
  fix: "bugfix",
  bugfix: "bugfix",
  hotfix: "hotfix",
  build: "chore",
  chore: "chore",
  ci: "chore",
  docs: "chore",
  perf: "chore",
  refactor: "chore",
  style: "chore",
  test: "chore",
};
const label = new RegExp(`^(${Object.keys(types).join("|")})(?:\\([^)]*\\))?!?:\\s*`, "i");
const fixes = /\b(?:fix(?:es|ed|ing)?|bugs?|broken|crash(?:es|ed|ing)?|regressions?)\b/i;
const chores = /^(?:chores?|docs?|document|refactor|rename|bump|upgrade|clean ?up|tests?|ci)\b/i;

/**
 * A Conventional Branch name for a task, such as `bugfix/login-redirect-1a2b3c4d`. The type is
 * guessed from the prompt, since the branch is needed before an agent has read it.
 */
export function conventionalBranch(task: Pick<Task, "id" | "title" | "body">): string {
  const subject = fallbackCommitMessage(task);
  const labelled = label.exec(subject)?.[1]?.toLowerCase();
  const guessed = chores.test(subject) ? "chore" : fixes.test(subject) ? "bugfix" : "feature";
  const type = labelled === undefined ? guessed : types[labelled]!;
  return `${type}/${slug(subject.replace(label, ""), 40)}-${task.id.slice(-8)}`;
}
