import { expect, test } from "vitest";

import {
  agentProviderSchema,
  agentProviders,
  artifactKindSchema,
  artifactKinds,
  runExitReasonSchema,
  runExitReasons,
  runStatusSchema,
  runStatuses,
  settingScopeSchema,
  settingScopes,
  taskNeedsInputReasonSchema,
  taskNeedsInputReasons,
  taskStatusSchema,
  taskStatuses,
} from "./index.js";

test.each([
  [
    taskStatusSchema,
    taskStatuses,
    ["draft", "queued", "working", "needs_input", "pending_approval", "done"],
  ],
  [taskNeedsInputReasonSchema, taskNeedsInputReasons, ["question", "permission", "auth", "budget"]],
  [runStatusSchema, runStatuses, ["pending", "running", "needs_input", "exited"]],
  [
    runExitReasonSchema,
    runExitReasons,
    ["completed", "error", "cancelled", "budget_exceeded", "timeout", "crashed"],
  ],
  [
    agentProviderSchema,
    agentProviders,
    ["claude", "codex", "grok", "antigravity", "opencode", "custom"],
  ],
  [artifactKindSchema, artifactKinds, ["branch", "worktree", "diff", "attachment"]],
  [settingScopeSchema, settingScopes, ["app", "project"]],
] as const)("enum %# accepts exactly its published values", (schema, values, expected) => {
  expect(values).toEqual(expected);
  for (const value of values) {
    expect(schema.parse(value)).toBe(value);
  }
  for (const value of ["", "unknown", values[0].toUpperCase(), null, undefined, 0]) {
    expect(schema.safeParse(value).success).toBe(false);
  }
});
