import { uuidv7 } from "#schema";
import { describe, expect, test } from "vitest";

import { API_VERSION, operations, type OperationName } from "./index.js";

const id = uuidv7(1);
const record = { id, deviceId: uuidv7(0), createdAt: 1, updatedAt: 1, deletedAt: null };
const project = { ...record, name: "Bottleneck", defaultBranch: null };
const task = {
  ...record,
  projectId: id,
  title: "Fix CI",
  body: "",
  status: "draft",
  needsInputReason: null,
  provider: null,
  model: null,
  effortLevel: null,
  tags: [],
};
const column = {
  id,
  name: "Review",
  tone: "pending_approval",
  show: "always",
  stacked: false,
  arrival: { action: "run", instructions: "Check it." },
  whenFinished: null,
  buttons: [{ label: null, action: "merge", to: id }],
};
const layout = {
  columns: [column],
  landing: {
    draft: id,
    queued: id,
    working: id,
    needs_input: id,
    pending_approval: id,
    done: id,
  },
};
const epic = { ...record, projectId: id, title: "Epic", body: "Goal", branch: "epic/goal" };
const run = {
  ...record,
  taskId: id,
  provider: "codex",
  model: "test-model",
  effort: { level: null, maxTurns: null, maxCostUsd: null, maxTokens: null },
  sessionId: null,
  costUsd: null,
  tokens: null,
  timing: { startedAt: null, finishedAt: null },
  status: "pending",
  exitReason: null,
};
const execution = {
  taskId: id,
  provider: "codex",
  selectedMode: "default",
  effectiveMode: null,
  pendingMode: null,
  runId: null,
  sandboxEnabled: null,
  modes: [],
  requests: [],
};
const workspace = {
  taskId: id,
  worktree: true,
  directories: [
    {
      directory: null,
      branch: "bottleneck/fix-ci",
      targetBranch: "main",
      merged: false,
      unmerged: true,
    },
  ],
  branch: "bottleneck/fix-ci",
  targetBranch: "main",
  phase: "ready",
  unmerged: true,
  error: null,
  failedCheck: null,
};
const upload = { id, filename: "screenshot.png", mediaType: "image/png", byteSize: 3 };
const attachment = {
  ...record,
  ...upload,
  taskId: id,
  runId: null,
  kind: "attachment",
  eventId: null,
};
const board = {
  layout,
  previous: null,
  problem: null,
  workflows: [{ id, name: "Work", layout, previous: null, problem: null }],
  assignments: { groups: { [id]: id }, projects: {} },
  projectWorkflows: { [id]: id },
};

const examples = {
  "attachments.create": {
    input: { filename: "screenshot.png", dataUrl: "data:image/png;base64,AAAA" },
    output: { attachment: upload },
  },
  "attachments.read": { input: { id }, output: { dataUrl: "data:image/png;base64,AAAA" } },
  "attachments.list": { input: { taskId: id }, output: { attachments: [attachment] } },
  "tasks.execution": { input: { id }, output: execution },
  "tasks.setPermissionMode": { input: { id, mode: "plan" }, output: execution },
  "tasks.resolveApproval": { input: { id, requestId: id, decision: "deny" }, output: execution },
  "tasks.answerQuestion": {
    input: { id, requestId: id, answers: { scope: ["Only the API"] } },
    output: execution,
  },
  "tasks.workspace": { input: { id }, output: workspace },
  "tasks.changes": {
    input: { id },
    output: {
      taskId: id,
      branch: "main",
      additions: 12,
      deletions: 3,
      conflicts: ["src/login.ts"],
      directories: [
        { directory: "api", branch: "main", additions: 1, deletions: 0, conflicts: null },
      ],
    },
  },
  "tasks.diff": {
    input: { id, compare: { kind: "changes", branch: "main" } },
    output: {
      taskId: id,
      branch: "main",
      files: [{ path: "example.txt", previousPath: null, patch: "@@ -1 +1 @@\n-old\n+new\n" }],
      truncated: false,
    },
  },
  "tasks.diffFile": {
    input: { id, path: "example.txt", compare: { kind: "uncommitted" } },
    output: {
      taskId: id,
      file: { path: "example.txt", previousPath: null, patch: "@@ -1 +1 @@\n-old\n+new\n" },
    },
  },
  "tasks.diffOptions": {
    input: { id },
    output: {
      taskId: id,
      branch: "bottleneck/example",
      targetBranch: "main",
      branches: ["main", "origin/main"],
      latestTurn: true,
      commits: [{ commit: "a".repeat(40), message: "Example", committedAt: 1 }],
    },
  },
  "tasks.branches": { input: { id }, output: { taskId: id, branches: ["main", "develop"] } },
  "tasks.branchConflicts": {
    input: { id, branch: "release" },
    output: { taskId: id, branch: "release", conflicts: ["src/app.ts"] },
  },
  "tasks.setBranch": {
    input: { id, branch: "develop", resolveConflicts: true },
    output: {
      taskId: id,
      branch: "develop",
      additions: 12,
      deletions: 3,
      conflicts: null,
      directories: [],
    },
  },
  "tasks.merge": { input: { id }, output: { ...workspace, phase: "merging" } },
  "tasks.resolveCheck": {
    input: { id, action: "fix" },
    output: { ...workspace, failedCheck: { command: "pnpm test", output: "1 failed" } },
  },
  "agents.usage": {
    input: { provider: "codex" },
    output: {
      provider: "codex",
      checkedAt: 1,
      observedAt: null,
      primary: null,
      weekly: null,
      detail: "No quota report",
    },
  },
  "usage.report": {
    input: { range: "7d" },
    output: {
      range: "7d",
      checkedAt: 2,
      periods: [1],
      sessions: [{ provider: "claude", count: 1 }],
      usage: [
        {
          period: 1,
          provider: "claude",
          model: "claude-opus-5-6",
          taskId: id,
          tokens: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 },
          cost: null,
        },
      ],
      unreadable: [],
      prices: { source: "bundled", updatedAt: 1 },
    },
  },
  "system.metrics": {
    input: {},
    output: {
      checkedAt: 1,
      uptimeSeconds: 60,
      cpu: { model: "Apple M3 Pro", usagePercent: 25, cores: [50, 0], loadAverage: [1, 2, 3] },
      memory: {
        totalBytes: 16,
        usedBytes: 8,
        compressedBytes: null,
        swapUsedBytes: 0,
        pressure: "normal",
      },
      gpu: null,
      network: { receivedPerSecond: 1.5, sentPerSecond: 0 },
      disk: { totalBytes: 100, freeBytes: 40 },
      battery: { percent: 80, charging: true },
      processes: [
        {
          pid: 10,
          parentPid: 1,
          name: "node",
          app: null,
          cpuPercent: 150,
          memoryBytes: 4,
          taskId: id,
        },
      ],
    },
  },
  "agents.catalog": { input: { provider: "codex" }, output: { provider: "codex", models: [] } },
  "meta.versions": {
    input: {},
    output: { apiVersion: API_VERSION, minSupportedVersion: "0.1.0", latestVersion: "0.2.0" },
  },
  "projects.list": { input: {}, output: { projects: [project] } },
  "projects.get": { input: { id }, output: { project } },
  "projects.create": { input: { name: "Bottleneck", repoPath: "/repo" }, output: { project } },
  "projects.update": { input: { id, extraDirectoryPaths: ["/extra"] }, output: { project } },
  "projects.directories": {
    input: { id },
    output: {
      projectId: id,
      directories: [
        { directory: null, name: "web" },
        { directory: "api", name: "api" },
      ],
    },
  },
  "projects.diff": {
    input: { id, directory: "api", compare: { kind: "uncommitted" } },
    output: {
      projectId: id,
      branch: "main",
      files: [{ path: "example.txt", previousPath: null, patch: "@@ -1 +1 @@\n-old\n+new\n" }],
      truncated: false,
    },
  },
  "projects.diffFile": {
    input: {
      id,
      path: "example.txt",
      compare: { kind: "branches", base: "origin/main", compare: "feature" },
    },
    output: { projectId: id, file: null },
  },
  "projects.diffOptions": {
    input: { id },
    output: {
      projectId: id,
      branch: "main",
      branches: ["main"],
      commits: [{ commit: "a".repeat(40), message: "Example", committedAt: 1 }],
    },
  },
  "epics.list": { input: { projectId: id }, output: { epics: [epic] } },
  "epics.create": { input: { projectId: id, title: "Epic", body: "Goal" }, output: { epic } },
  "epics.update": { input: { id, title: "Epic", body: "Goal" }, output: { epic } },
  "epics.addTask": { input: { id, title: "Task", body: "Work" }, output: { task } },
  "epics.setTask": { input: { taskId: id, epicId: null }, output: { task } },
  "conversations.current": { input: {}, output: { task: { ...task, conversation: {} } } },
  "conversations.send": {
    input: { message: "What needs me today?", provider: "claude", context: "new" },
    output: { task: { ...task, conversation: {} } },
  },
  "board.get": { input: {}, output: board },
  "board.save": {
    input: { layout, moves: [{ from: id, to: column.id }], workflow: { id, name: "Work" } },
    output: { ...board, previous: layout },
  },
  "board.assign": {
    input: { target: { kind: "group", id }, workflowId: null },
    output: board,
  },
  "board.deleteWorkflow": { input: { id }, output: board },
  "tasks.list": { input: { projectId: id, status: "queued" }, output: { tasks: [task] } },
  "tasks.get": { input: { id }, output: { task } },
  "tasks.create": { input: { projectId: id, title: "Fix CI", body: "" }, output: { task } },
  "tasks.update": {
    input: { id, title: "Updated", body: "", status: "needs_input", needsInputReason: "question" },
    output: { task },
  },
  "tasks.move": {
    input: { id, columnId: column.id, discardUnmerged: true },
    output: {
      task: { ...task, placement: { columnId: column.id, status: "draft" } },
      workspace: null,
    },
  },
  "tasks.delete": { input: { id }, output: { task: { ...task, deletedAt: 2 } } },
  "tasks.respond": { input: { id, message: "Please adjust the result." }, output: { task } },
  "runs.list": { input: { taskId: id }, output: { runs: [run] } },
  "events.list": { input: { taskId: id }, output: { events: [] } },
  "settings.get": {
    input: { scope: "app", projectId: null, key: "agent.defaults" },
    output: { setting: null },
  },
  "settings.update": {
    input: { scope: "app", projectId: null, key: "agent.defaults", value: null },
    output: {
      setting: { ...record, scope: "app", projectId: null, key: "agent.defaults", value: null },
    },
  },
} satisfies Record<OperationName, { input: unknown; output: unknown }>;

describe.each(Object.entries(examples))("%s", (name, example) => {
  const operation = operations[name as OperationName];

  test("parses valid request and response shapes", () => {
    expect(operation.input.parse(example.input)).toEqual(example.input);
    expect(operation.output.parse(example.output)).toEqual(example.output);
  });

  test("ignores unknown envelope fields for forward compatibility", () => {
    expect(operation.input.parse({ ...example.input, futureField: true })).toEqual(example.input);
    expect(operation.output.parse({ ...example.output, futureField: true })).toEqual(
      example.output,
    );
  });

  test("rejects a missing response payload", () => {
    expect(operation.output.safeParse({}).success).toBe(false);
    expect(operation.output.safeParse(null).success).toBe(false);
  });
});

test.each(["projects.get", "tasks.get", "tasks.delete", "tasks.update", "tasks.respond"] as const)(
  "%s requires a UUIDv7 ID",
  (name) => {
    for (const input of [
      {},
      { id: null },
      { id: "invalid" },
      { id: "00000000-0000-4000-8000-000000000000" },
    ]) {
      expect(operations[name].input.safeParse(input).success).toBe(false);
    }
  },
);

test("tasks.respond requires a nonempty message and trims its boundaries", () => {
  const schema = operations["tasks.respond"].input;
  expect(schema.parse({ id, message: "  Fix spacing.\nKeep the layout.  " })).toEqual({
    id,
    message: "Fix spacing.\nKeep the layout.",
  });
  for (const message of [undefined, null, "", " \n\t", 1]) {
    expect(schema.safeParse({ id, message }).success).toBe(false);
  }
});

test.each(["tasks.list", "runs.list"] as const)("%s accepts omitted filters", (name) => {
  expect(operations[name].input.parse({})).toEqual({});
});

test.each([
  ["tasks.list", "projectId", id],
  ["tasks.list", "status", "done"],
  ["runs.list", "taskId", id],
] as const)("%s filter %s must be valid or omitted", (name, key, value) => {
  expect(operations[name].input.parse({ [key]: value })).toEqual({ [key]: value });
  for (const invalid of [undefined, null, "invalid"]) {
    expect(operations[name].input.safeParse({ [key]: invalid }).success).toBe(false);
  }
});

test.each(["tasks.create", "tasks.update"] as const)(
  "%s supports omitted and null run preferences",
  (name) => {
    const input = examples[name].input;
    expect(operations[name].input.parse(input)).toEqual(input);
    const defaults = { ...input, provider: null, model: null, effortLevel: null };
    expect(operations[name].input.parse(defaults)).toEqual(defaults);
    const overrides = {
      ...input,
      provider: "custom",
      model: "future-model",
      effortLevel: "future-level",
    };
    expect(operations[name].input.parse(overrides)).toEqual(overrides);
    for (const key of ["provider", "model", "effortLevel"]) {
      for (const value of ["", undefined]) {
        expect(operations[name].input.safeParse({ ...input, [key]: value }).success).toBe(false);
      }
    }
    expect(operations[name].input.safeParse({ ...input, provider: "unknown" }).success).toBe(false);
  },
);

test.each(["projectId", "title", "body"])("tasks.create requires %s", (key) => {
  const input: Record<string, unknown> = { ...examples["tasks.create"].input };
  delete input[key];
  expect(operations["tasks.create"].input.safeParse(input).success).toBe(false);
});

test.each([{ projectId: "invalid" }, { title: "" }, { body: null }])(
  "tasks.create rejects invalid fields %j",
  (patch) => {
    expect(
      operations["tasks.create"].input.safeParse({ ...examples["tasks.create"].input, ...patch })
        .success,
    ).toBe(false);
  },
);

test("tasks.update accepts partial changes and requires omission instead of undefined", () => {
  const schema = operations["tasks.update"].input;
  expect(schema.parse({ id })).toEqual({ id });
  expect(schema.parse({ id, projectId: id })).toEqual({ id, projectId: id });
  expect(schema.parse({ id, needsInputReason: null })).toEqual({ id, needsInputReason: null });
  for (const key of ["projectId", "title", "body", "status", "needsInputReason"]) {
    expect(schema.safeParse({ id, [key]: undefined }).success).toBe(false);
  }
  for (const patch of [
    { projectId: "invalid" },
    { projectId: null },
    { title: "" },
    { body: null },
    { status: "unknown" },
    { needsInputReason: "approval" },
  ]) {
    expect(schema.safeParse({ id, ...patch }).success).toBe(false);
  }
});

test.each([
  { apiVersion: API_VERSION + 1 },
  { apiVersion: String(API_VERSION) },
  { minSupportedVersion: "" },
  { latestVersion: "" },
])("meta.versions rejects invalid version metadata %j", (patch) => {
  expect(
    operations["meta.versions"].output.safeParse({ ...examples["meta.versions"].output, ...patch })
      .success,
  ).toBe(false);
});

test.each([
  ["projects.list", { projects: {} }],
  ["projects.get", { project: { ...project, repoPath: "/repo" } }],
  ["tasks.list", { tasks: [{ ...task, status: "unknown" }] }],
  ["tasks.get", { task: { ...task, title: "" } }],
  ["tasks.create", { task: { ...task, projectId: "invalid" } }],
  ["tasks.update", { task: { ...task, needsInputReason: "question" } }],
  ["tasks.delete", { task: { ...task, deletedAt: -1 } }],
  ["runs.list", { runs: [{ ...run, status: "running" }] }],
] as const)("%s rejects invalid nested response data", (name, output) => {
  expect(operations[name].output.safeParse(output).success).toBe(false);
});

test("response entities preserve unknown sync fields", () => {
  const output = { task: { ...task, futureField: { keep: true } } };
  expect(operations["tasks.get"].output.parse(output)).toEqual(output);
});

test.each(["settings.get", "settings.update"] as const)("%s validates project scope", (name) => {
  const input = examples[name].input;
  for (const invalid of [
    { scope: "app", projectId: id },
    { scope: "project", projectId: null },
    { scope: "invalid", projectId: null },
  ]) {
    expect(operations[name].input.safeParse({ ...input, ...invalid }).success).toBe(false);
  }
  expect(
    operations[name].input.safeParse({ ...input, scope: "project", projectId: id }).success,
  ).toBe(true);
});

test.each([0, 501, -1, 1.5, null, undefined])(
  "events.list rejects invalid page size %j",
  (limit) => {
    expect(operations["events.list"].input.safeParse({ taskId: id, limit }).success).toBe(false);
  },
);

test("events.list accepts optional history cursors and explicit sort order", () => {
  const input = { taskId: id, beforeId: id, order: "desc", limit: 100 };
  expect(operations["events.list"].input.parse(input)).toEqual(input);
  expect(operations["events.list"].input.parse({ taskId: id, order: "asc" })).toEqual({
    taskId: id,
    order: "asc",
  });
  // Defaults stay implicit, preserving the existing oldest-first contract.
  expect(operations["events.list"].input.parse({ taskId: id })).toEqual({ taskId: id });
});

test.each([
  { beforeId: "invalid" },
  { beforeId: null },
  { beforeId: undefined },
  { order: "descending" },
  { order: null },
  { order: undefined },
])("events.list rejects invalid history inputs %j", (patch) => {
  expect(operations["events.list"].input.safeParse({ taskId: id, ...patch }).success).toBe(false);
});

test("project paths are input-only and optional creation fields stay optional", () => {
  expect(
    operations["projects.create"].input.parse({
      name: "Bottleneck",
      repoPath: "/repo",
      defaultBranch: null,
      extraDirectoryPaths: ["/extra"],
    }),
  ).toMatchObject({ repoPath: "/repo", extraDirectoryPaths: ["/extra"] });
  expect(
    operations["projects.create"].output.safeParse({ project: { ...project, repoPath: "/repo" } })
      .success,
  ).toBe(false);
});
