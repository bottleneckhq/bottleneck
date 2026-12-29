import { expect, test } from "vitest";

import {
  artifactSchema,
  eventSchema,
  projectSchema,
  runSchema,
  settingSchema,
  taskSchema,
} from "./entities.js";
import {
  artifactDeviceLocalSchema,
  cliExecutableDeviceLocalSchema,
  projectDeviceLocalSchema,
} from "./device-local.js";
import { SCHEMA_VERSION } from "./version.js";
import { uuidv7 } from "./uuid.js";

const now = 1_700_000_000_000;

function record(offset = 0) {
  const timestamp = now + offset;
  return {
    id: uuidv7(timestamp),
    createdAt: timestamp,
    updatedAt: timestamp,
    deletedAt: null,
    deviceId: uuidv7(now - 1_000),
  };
}

function roundTrip<T>(schema: { parse: (value: unknown) => T }, value: unknown): T {
  const parsed = schema.parse(value);
  return schema.parse(JSON.parse(JSON.stringify(parsed)) as unknown);
}

test("SCHEMA_VERSION is a positive integer", () => {
  expect(SCHEMA_VERSION).toBe(1);
});

test("project round-trips and keeps unknown fields", () => {
  const parsed = roundTrip(projectSchema, {
    ...record(),
    name: "Bottleneck",
    defaultBranch: "main",
    futureField: { keep: true },
  });

  expect(parsed.name).toBe("Bottleneck");
  expect(parsed["futureField"]).toEqual({ keep: true });
});

test("project rejects device-local paths", () => {
  const result = projectSchema.safeParse({
    ...record(),
    name: "Bottleneck",
    defaultBranch: null,
    repoPath: "/tmp/bottleneck",
  });

  expect(result.success).toBe(false);
});

test("task round-trips through each status", () => {
  const projectId = uuidv7(now);
  const draft = roundTrip(taskSchema, {
    ...record(1),
    projectId,
    title: "Add schema",
    body: "",
    status: "draft",
    needsInputReason: null,
    provider: null,
    model: null,
    effortLevel: null,
  });
  expect(draft.status).toBe("draft");

  const waiting = roundTrip(taskSchema, {
    ...record(2),
    projectId,
    title: "Answer the agent",
    body: "Explain the failure",
    status: "needs_input",
    needsInputReason: "question",
    provider: "grok",
    model: "grok-4.5",
    effortLevel: "high",
    deletedAt: now + 2,
  });
  expect(waiting.needsInputReason).toBe("question");
  expect(waiting.provider).toBe("grok");
  expect(waiting.effortLevel).toBe("high");
  expect(waiting.deletedAt).toBe(now + 2);
});

test("task may have a reason only while it needs input", () => {
  const base = {
    ...record(3),
    projectId: uuidv7(now),
    title: "Fix the build",
    body: "CI is red",
    provider: null,
    model: null,
    effortLevel: null,
  };

  expect(
    taskSchema.safeParse({ ...base, status: "needs_input", needsInputReason: null }).success,
  ).toBe(true);
  expect(
    taskSchema.safeParse({ ...base, status: "working", needsInputReason: "permission" }).success,
  ).toBe(false);
  expect(
    taskSchema.safeParse({
      ...base,
      status: "pending_approval",
      needsInputReason: null,
    }).success,
  ).toBe(true);
});

test("run round-trips and enforces exit timing", () => {
  const taskId = uuidv7(now);
  const running = roundTrip(runSchema, {
    ...record(4),
    taskId,
    provider: "claude",
    model: "claude-sonnet",
    effort: { level: "high", maxTurns: 20, maxCostUsd: 2, maxTokens: null },
    sessionId: null,
    costUsd: null,
    tokens: null,
    timing: { startedAt: now, finishedAt: null },
    status: "running",
    exitReason: null,
  });
  expect(running.provider).toBe("claude");

  const finished = roundTrip(runSchema, {
    ...record(5),
    taskId,
    provider: "custom",
    model: "local",
    effort: { level: null, maxTurns: null, maxCostUsd: null, maxTokens: null },
    sessionId: "sess_1",
    costUsd: 0.12,
    tokens: { input: 10, output: 4, total: 14 },
    timing: { startedAt: now, finishedAt: now + 50 },
    status: "exited",
    exitReason: "completed",
  });
  expect(finished.exitReason).toBe("completed");
  expect(finished.tokens?.total).toBe(14);

  expect(
    runSchema.safeParse({
      ...record(6),
      taskId,
      provider: "codex",
      model: "gpt",
      effort: { level: null, maxTurns: null, maxCostUsd: null, maxTokens: null },
      sessionId: null,
      costUsd: null,
      tokens: null,
      timing: { startedAt: now, finishedAt: null },
      status: "exited",
      exitReason: null,
    }).success,
  ).toBe(false);
});

test("event, artifact, and setting round-trip", () => {
  const taskId = uuidv7(now);
  const event = roundTrip(eventSchema, {
    ...record(7),
    taskId,
    runId: null,
    kind: "agent.question",
    message: "Which file?",
    data: { choices: ["a.ts"] },
  });
  expect(event.kind).toBe("agent.question");
  expect(eventSchema.safeParse({ ...event, kind: "mod.custom" }).success).toBe(true);

  const artifact = roundTrip(artifactSchema, {
    ...record(8),
    taskId,
    runId: null,
    kind: "worktree",
    branchName: "bottleneck/schema",
    baseBranch: "main",
    mergedCommit: null,
  });
  expect(artifact.kind).toBe("worktree");

  expect(
    roundTrip(artifactSchema, {
      ...record(12),
      taskId,
      runId: null,
      kind: "branch",
      branchName: "main",
    }).kind,
  ).toBe("branch");
  expect(
    roundTrip(artifactSchema, {
      ...record(13),
      taskId,
      runId: uuidv7(now + 5),
      kind: "diff",
      summary: "1 file changed",
    }).kind,
  ).toBe("diff");
  expect(
    roundTrip(artifactSchema, {
      ...record(14),
      taskId,
      runId: null,
      kind: "attachment",
      eventId: null,
      filename: "shot.png",
      mediaType: "image/png",
      byteSize: 12,
    }).kind,
  ).toBe("attachment");

  const setting = roundTrip(settingSchema, {
    ...record(9),
    scope: "app",
    projectId: null,
    key: "theme",
    value: { color: "ink" },
  });
  expect(setting.value).toEqual({ color: "ink" });
});

test("setting scope matches projectId", () => {
  expect(
    settingSchema.safeParse({
      ...record(10),
      scope: "project",
      projectId: null,
      key: "limit",
      value: 2,
    }).success,
  ).toBe(false);
});

test("artifact rejects a worktree path on the syncable record", () => {
  expect(
    artifactSchema.safeParse({
      ...record(11),
      taskId: uuidv7(now),
      runId: null,
      kind: "worktree",
      branchName: "bottleneck/schema",
      baseBranch: "main",
      mergedCommit: null,
      worktreePath: "/tmp/wt",
    }).success,
  ).toBe(false);
});

test("device-local schemas accept paths and nothing else syncs them", () => {
  const deviceId = uuidv7(now - 1_000);
  const project = projectDeviceLocalSchema.parse({
    projectId: uuidv7(now),
    deviceId,
    repoPath: "/home/me/bottleneck",
    extraDirectoryPaths: ["/home/me/notes"],
    updatedAt: now,
  });
  expect(project.repoPath).toBe("/home/me/bottleneck");

  const artifact = artifactDeviceLocalSchema.parse({
    artifactId: uuidv7(now + 8),
    deviceId,
    worktreePath: "/tmp/wt",
    sourcePath: null,
    updatedAt: now,
  });
  expect(artifact.worktreePath).toBe("/tmp/wt");

  const cli = cliExecutableDeviceLocalSchema.parse({
    deviceId,
    provider: "grok",
    executablePath: "/usr/local/bin/grok",
    updatedAt: now,
  });
  expect(cli.provider).toBe("grok");
});
