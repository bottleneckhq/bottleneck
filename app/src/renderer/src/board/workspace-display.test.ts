import type { WorkspaceState } from "#api";
import { uuidv7 } from "#schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { isMergeable, workspaceLabel } from "./workspace-display";
import { BranchChanges, ConflictWarning, WorktreeStatus } from "./Worktree";
import { WorktreeFields } from "./WorktreeFields";

const ready: WorkspaceState = {
  taskId: uuidv7(),
  worktree: true,
  directories: [],
  branch: "bottleneck/fix",
  targetBranch: "develop",
  phase: "ready",
  unmerged: true,
  error: null,
  failedCheck: null,
};
const review = { status: "pending_approval" } as const;
const done = { status: "done" } as const;

test("reviewed worktrees and stopped or waiting ones with saved changes merge when finished", () => {
  expect(isMergeable(review, ready)).toBe(true);
  expect(isMergeable({ status: "draft" }, ready)).toBe(true);
  expect(isMergeable({ status: "draft" }, { ...ready, unmerged: false })).toBe(false);
  const waiting = { status: "needs_input", needsInputReason: "question" } as const;
  expect(isMergeable(waiting, ready)).toBe(true);
  expect(isMergeable(waiting, { ...ready, unmerged: false })).toBe(false);
  expect(isMergeable({ ...waiting, needsInputReason: "permission" }, ready)).toBe(false);
  expect(isMergeable(review, { ...ready, phase: "none" })).toBe(false);
  expect(isMergeable(review, null)).toBe(false);
});

test("cards label unmerged changes in review and done and keep progress and errors visible", () => {
  expect(workspaceLabel(review, ready)).toBe("Unmerged");
  expect(workspaceLabel(review, { ...ready, unmerged: false })).toBeNull();
  expect(workspaceLabel(review, { ...ready, phase: "checking" })).toBe("Running check");
  expect(workspaceLabel(review, { ...ready, error: "Conflict" })).toBe("Worktree error");
  const merged = { ...ready, phase: "merged", unmerged: false } as const;
  expect(workspaceLabel(review, merged)).toBeNull();
  expect(isMergeable(review, merged)).toBe(false);
  expect(workspaceLabel(done, ready)).toBe("Unmerged");
  expect(workspaceLabel(done, { ...ready, unmerged: false })).toBeNull();
  expect(workspaceLabel(done, merged)).toBeNull();
  expect(
    workspaceLabel(review, { ...ready, phase: "none", worktree: false, unmerged: false }),
  ).toBeNull();
});

test("task detail shows worktree progress and errors above the reply without idle labels", () => {
  const render = (workspace: WorkspaceState) =>
    renderToStaticMarkup(createElement(WorktreeStatus, { workspace }));
  expect(render(ready)).toBe("");
  expect(render({ ...ready, unmerged: false })).toBe("");
  expect(render({ ...ready, phase: "none", unmerged: false })).toBe("");
  expect(render({ ...ready, phase: "merged", unmerged: false })).toBe("");
  expect(render({ ...ready, phase: "preparing" })).toContain('role="status"');
  expect(render({ ...ready, phase: "merging", error: "Conflict" })).toContain(
    "Merging into develop",
  );
  expect(render({ ...ready, phase: "checking" })).toContain("Running the project&#x27;s check");
  expect(render({ ...ready, error: "Conflict" })).toMatch(/role="alert"[^>]*>Conflict/);
});

test("project settings explain a plain folder and a limit that prevents parallel tasks", () => {
  const value = {
    enabled: true,
    conventionalCommits: false,
    conventionalBranches: false,
    epicBranchPattern: "",
    copyFiles: "",
    setupCommand: "",
    checkCommand: "",
    directories: {},
  };
  const render = (props: object) =>
    renderToStaticMarkup(
      createElement(WorktreeFields, {
        value,
        directories: [],
        unavailable: false,
        agentsPerProject: 1,
        onChange: () => {},
        ...props,
      }),
    );
  expect(render({})).toContain("tasks still run one at a time");
  expect(render({ agentsPerProject: 4 })).not.toContain("one at a time");
  const plain = render({ unavailable: true, value: { ...value, enabled: false } });
  expect(plain).toContain("not a Git repository");
  expect(plain).toMatch(/type="checkbox"[^>]*disabled/);
  expect(plain).not.toContain("Setup command");
});

test("the dock shows the pending lines and where they go, and hides without a branch", () => {
  const changes = {
    taskId: uuidv7(),
    branch: "develop",
    additions: 12,
    deletions: 3,
    conflicts: [],
    directories: [],
  };
  const html = renderToStaticMarkup(createElement(BranchChanges, { changes, worktree: true }));
  expect(html).toContain("<code>develop</code>");
  expect(html).toContain("+12");
  expect(html).toContain("−3");
  expect(html).toContain("merges into develop");
  const render = (value: typeof changes | null) =>
    renderToStaticMarkup(createElement(BranchChanges, { changes: value, worktree: false }));
  expect(render(changes)).toContain("uncommitted");
  expect(render(null)).toBe("");
  expect(
    renderToStaticMarkup(
      createElement(BranchChanges, { changes: { ...changes, branch: null }, worktree: false }),
    ),
  ).toBe("");
  const editable = renderToStaticMarkup(
    createElement(BranchChanges, {
      changes,
      worktree: true,
      worktreeBranch: ready.branch,
      onChange: () => {},
    }),
  );
  expect(editable).toMatch(
    /title="bottleneck\/fix merges into develop\..*\+12.*−3.*→.*<code>develop<\/code>/,
  );
  expect(editable).toContain('aria-label="Merge into: develop. Change branch"');
  expect(html).not.toContain("<button");
});

test("Merge is flagged when a test merge finds conflicts, and not otherwise", () => {
  const changes = {
    taskId: uuidv7(),
    branch: "develop",
    additions: 1,
    deletions: 0,
    directories: [],
  };
  const render = (conflicts: string[] | null) =>
    renderToStaticMarkup(createElement(ConflictWarning, { changes: { ...changes, conflicts } }));
  expect(render(["a.txt", "b.txt"])).toMatch(
    /title="Merging develop conflicts in 2 files: a\.txt, b\.txt\..*2 conflicts/,
  );
  expect(render([])).toBe("");
  expect(render(null)).toBe("");
});

test("a failed check shows its output and offers the agent fix, with a card label", () => {
  const failed = {
    ...ready,
    error: "The check failed after merging develop.",
    failedCheck: { command: "pnpm test", output: "1 test failed" },
  };
  expect(workspaceLabel(review, failed)).toBe("Check failed");
  const html = renderToStaticMarkup(
    createElement(WorktreeStatus, { workspace: failed, onResolveCheck: () => {} }),
  );
  expect(html).toContain("$ pnpm test\n1 test failed");
  expect(html).toContain("uses tokens");
  expect(html).toMatch(/>Dismiss<\/button>.*>Ask agent to fix<\/button>/);
  const shown = renderToStaticMarkup(createElement(WorktreeStatus, { workspace: failed }));
  expect(shown).toContain("1 test failed");
  expect(shown).not.toContain("<button");
});
