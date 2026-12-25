import { describe, expect, test } from "vitest";

import {
  artifactSchema,
  effortBudgetSchema,
  eventSchema,
  projectSchema,
  runExitReasons,
  runSchema,
  settingSchema,
  taskNeedsInputReasons,
  taskSchema,
  taskStatuses,
  tokenUsageSchema,
  uuidv7,
} from "./index.js";

const record = {
  id: uuidv7(1),
  deviceId: uuidv7(0),
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};
const task = {
  ...record,
  projectId: uuidv7(2),
  title: "Fix CI",
  body: "",
  status: "draft",
  needsInputReason: null,
  provider: null,
  model: null,
  effortLevel: null,
};
const effort = { level: null, maxTurns: null, maxCostUsd: null, maxTokens: null };
const run = {
  ...record,
  taskId: task.id,
  provider: "codex",
  model: "model",
  effort,
  sessionId: null,
  costUsd: null,
  tokens: null,
  status: "pending",
  exitReason: null,
  timing: { startedAt: null, finishedAt: null },
};

test("projects accept nullable branches but reject empty names and branches", () => {
  const project = { ...record, name: "Bottleneck", defaultBranch: null };
  expect(projectSchema.parse(project)).toEqual(project);
  expect(projectSchema.safeParse({ ...project, name: "" }).success).toBe(false);
  expect(projectSchema.safeParse({ ...project, defaultBranch: "" }).success).toBe(false);
});

describe("tasks", () => {
  test.each(taskStatuses)("status %s requires the matching reason shape", (status) => {
    const needsInputReason = status === "needs_input" ? "question" : null;
    expect(taskSchema.safeParse({ ...task, status, needsInputReason }).success).toBe(true);
    expect(
      taskSchema.safeParse({
        ...task,
        status,
        needsInputReason: needsInputReason === null ? "question" : null,
      }).success,
    ).toBe(false);
  });

  test.each(taskNeedsInputReasons)("accepts needs_input reason %s", (needsInputReason) => {
    expect(taskSchema.safeParse({ ...task, status: "needs_input", needsInputReason }).success).toBe(
      true,
    );
  });

  test.each(["provider", "model", "effortLevel"] as const)(
    "%s must be present and may be null to use settings defaults",
    (key) => {
      expect(taskSchema.parse(task)[key]).toBeNull();
      const missing: Record<string, unknown> = { ...task };
      delete missing[key];
      expect(taskSchema.safeParse(missing).success).toBe(false);
      expect(taskSchema.safeParse({ ...task, [key]: "" }).success).toBe(false);
    },
  );

  test.each([
    { title: "" },
    { body: null },
    { projectId: "invalid" },
    { provider: "unknown" },
    { status: "cancelled" },
    { needsInputReason: "approval" },
  ])("rejects invalid fields %j", (patch) => {
    expect(taskSchema.safeParse({ ...task, ...patch }).success).toBe(false);
  });

  test("accepts provider-specific model and effort names", () => {
    expect(
      taskSchema.parse({
        ...task,
        provider: "custom",
        model: "future-model",
        effortLevel: "future-level",
      }),
    ).toMatchObject({ provider: "custom", model: "future-model", effortLevel: "future-level" });
  });
});

describe("effort and usage", () => {
  test("accepts unset caps, zero cost, and positive integer caps", () => {
    expect(effortBudgetSchema.parse(effort)).toEqual(effort);
    const capped = { level: "high", maxTurns: 1, maxCostUsd: 0, maxTokens: 1 };
    expect(effortBudgetSchema.parse(capped)).toEqual(capped);
    expect(tokenUsageSchema.parse({ input: 0, output: 0, total: 0 })).toEqual({
      input: 0,
      output: 0,
      total: 0,
    });
  });

  test.each([
    { level: "" },
    { maxTurns: 0 },
    { maxTurns: -1 },
    { maxTurns: 1.5 },
    { maxTokens: 0 },
    { maxTokens: -1 },
    { maxTokens: 1.5 },
    { maxCostUsd: -0.01 },
    { maxCostUsd: Infinity },
    { maxCostUsd: NaN },
  ])("rejects invalid effort caps %j", (patch) => {
    expect(effortBudgetSchema.safeParse({ ...effort, ...patch }).success).toBe(false);
  });

  test.each(["input", "output", "total"] as const)("validates token count %s", (key) => {
    for (const value of [-1, 0.5, Infinity, NaN, "1", null, undefined]) {
      expect(
        tokenUsageSchema.safeParse({ input: 0, output: 0, total: 0, [key]: value }).success,
      ).toBe(false);
    }
  });
});

describe("runs", () => {
  test.each([
    { status: "pending", timing: { startedAt: null, finishedAt: null } },
    { status: "running", timing: { startedAt: 0, finishedAt: null } },
    { status: "needs_input", timing: { startedAt: 0, finishedAt: null } },
  ])("accepts $status with matching timing and no exit reason", (patch) => {
    expect(runSchema.parse({ ...run, ...patch })).toMatchObject(patch);
    expect(runSchema.safeParse({ ...run, ...patch, exitReason: "completed" }).success).toBe(false);
    expect(
      runSchema.safeParse({ ...run, ...patch, timing: { ...patch.timing, finishedAt: 1 } }).success,
    ).toBe(false);
  });

  test.each([
    { status: "pending", timing: { startedAt: 0, finishedAt: null } },
    { status: "running", timing: { startedAt: null, finishedAt: null } },
    { status: "needs_input", timing: { startedAt: null, finishedAt: null } },
    { status: "exited", exitReason: null, timing: { startedAt: 0, finishedAt: 1 } },
    { status: "exited", exitReason: "completed", timing: { startedAt: null, finishedAt: 1 } },
    { status: "exited", exitReason: "completed", timing: { startedAt: 0, finishedAt: null } },
    { status: "exited", exitReason: "completed", timing: { startedAt: 2, finishedAt: 1 } },
  ])("rejects inconsistent lifecycle %j", (patch) => {
    expect(runSchema.safeParse({ ...run, ...patch }).success).toBe(false);
  });

  test.each(runExitReasons)("accepts exit reason %s and equal start/finish times", (exitReason) => {
    expect(
      runSchema.safeParse({
        ...run,
        status: "exited",
        exitReason,
        timing: { startedAt: 0, finishedAt: 0 },
      }).success,
    ).toBe(true);
  });

  test.each([{ costUsd: -1 }, { sessionId: "" }, { model: "" }, { provider: "unknown" }])(
    "rejects invalid run field %j",
    (patch) => {
      expect(runSchema.safeParse({ ...run, ...patch }).success).toBe(false);
    },
  );
});

test("events preserve JSON data and accept new event kinds", () => {
  const event = {
    ...record,
    taskId: task.id,
    runId: null,
    kind: "mod.future_event",
    message: null,
    data: { nested: [null, true, 1, "text", { key: "value" }] },
  };
  expect(eventSchema.parse(event)).toEqual(event);
  expect(eventSchema.safeParse({ ...event, kind: "" }).success).toBe(false);
  for (const value of [undefined, () => 1, 1n, NaN, Infinity]) {
    expect(eventSchema.safeParse({ ...event, data: { value } }).success).toBe(false);
  }
});

test.each([
  { kind: "branch", branchName: "" },
  { kind: "worktree" },
  { kind: "worktree", branchName: "bottleneck/a", mergedCommit: null },
  { kind: "diff", summary: null },
  { kind: "attachment", eventId: null, filename: "", mediaType: "image/png", byteSize: 0 },
  { kind: "attachment", eventId: null, filename: "a.png", mediaType: "", byteSize: 0 },
  { kind: "attachment", eventId: null, filename: "a.png", mediaType: "image/png", byteSize: -1 },
  { kind: "attachment", eventId: null, filename: "a.png", mediaType: "image/png", byteSize: 0.5 },
  { kind: "unknown" },
])("rejects invalid artifact variant %j", (variant) => {
  expect(
    artifactSchema.safeParse({ ...record, taskId: task.id, runId: null, ...variant }).success,
  ).toBe(false);
});

test("artifacts accept an empty diff and zero-byte attachment", () => {
  for (const variant of [
    { kind: "diff", summary: "" },
    {
      kind: "attachment",
      eventId: null,
      filename: "empty.txt",
      mediaType: "text/plain",
      byteSize: 0,
    },
  ]) {
    expect(
      artifactSchema.safeParse({ ...record, taskId: task.id, runId: null, ...variant }).success,
    ).toBe(true);
  }
});

test("settings enforce both scope directions and JSON values", () => {
  const setting = {
    ...record,
    scope: "project",
    projectId: task.projectId,
    key: "limit",
    value: null,
  };
  expect(settingSchema.parse(setting)).toEqual(setting);
  expect(settingSchema.safeParse({ ...setting, scope: "app" }).success).toBe(false);
  expect(settingSchema.safeParse({ ...setting, projectId: null }).success).toBe(false);
  expect(settingSchema.safeParse({ ...setting, key: "" }).success).toBe(false);
  expect(settingSchema.safeParse({ ...setting, value: { callback: () => 1 } }).success).toBe(false);
});
