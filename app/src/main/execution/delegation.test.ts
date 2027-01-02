import { GENERAL_PROJECT_ID, uuidv7, type Event } from "#schema";
import { afterEach, expect, test, vi } from "vitest";

import type { DelegateEpic } from "../../shared/delegation.js";
import { visibilityKey } from "../../shared/agent-visibility.js";
import { formatEpicReference, formatTaskReference } from "../../shared/task-references.js";
import type { AgentCatalog } from "../agents/catalog.js";
import type { SessionEvent, SessionRequest, SessionResult } from "../agents/types.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createDelegationRequests } from "../services/delegation.js";
import { createEpicsService } from "../services/epics.js";
import { createSettingsService } from "../services/settings.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import { createTasksService } from "../services/tasks.js";
import { delegateInstruction, splitProposal, suggestedAgent } from "./delegation.js";
import { createDispatcher } from "./dispatcher.js";
import { createExecutionPermissions } from "./permissions.js";
import { createExecutionStore } from "./store.js";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const sonnet = {
  provider: "claude" as const,
  id: "claude-sonnet-5-6",
  label: "Sonnet 5.6",
  efforts: ["low", "high"],
};
const luna = { provider: "codex" as const, id: "gpt-6-luna", label: "gpt-6-luna", efforts: [] };

const proposal = {
  epic: { title: "Search", notes: "Schema first." },
  tasks: [
    { title: "Add the index", prompt: "Add it.", model: "claude-sonnet-5-6", effort: "low" },
    {
      title: "Add [the] box",
      prompt: "Use:\n```ts\nconst a = {};\n```",
      provider: "codex",
      dependsOn: ["add the index"],
    },
    { title: "Write docs", prompt: "Document it.", provider: "grok", model: "missing" },
  ],
};
const block = (value: unknown = proposal) =>
  `<bottleneck-tasks>\n${JSON.stringify(value)}\n</bottleneck-tasks>`;

test.each([
  ["plain", block()],
  ["fenced", `\`\`\`json\n${block()}\n\`\`\``],
  ["fenced inside", block().replace("{", "```json\n{").replace(/\}\n</, "}\n```\n<")],
  ["on one line", block().replaceAll("\n<", "<").replace(">\n", ">")],
])("reads a %s block and leaves the rest of the reply", (_name, text) => {
  const split = splitProposal(`Here is the split.\n\n${text}\n`);
  expect(split.text).toBe("Here is the split.");
  expect(split.proposal?.tasks.map(({ title }) => title)).toEqual([
    "Add the index",
    "Add [the] box",
    "Write docs",
  ]);
  expect(split.proposal?.tasks[1]!.prompt).toContain("```ts\nconst a = {};\n```");
});

test.each([
  ["no block", "Which part comes first?"],
  ["broken JSON", "<bottleneck-tasks>\n{ tasks: }\n</bottleneck-tasks>"],
  ["no tasks", block({ tasks: [] })],
  ["too many tasks", block({ tasks: Array(21).fill({ title: "A", prompt: "B" }) })],
  ["an empty prompt", block({ tasks: [{ title: "A", prompt: " " }] })],
  ["a cut-off block", block().slice(0, -30)],
])("keeps the whole reply when it has %s", (_name, text) => {
  expect(splitProposal(text)).toEqual({ text, proposal: null });
});

test("keeps only what this device can run from a suggestion", () => {
  const models = [sonnet, luna];
  const agent = (value: { provider?: string; model?: string; effort?: string }) =>
    suggestedAgent(
      { provider: null, model: null, effort: null, title: "", prompt: "", dependsOn: [], ...value },
      [...models],
    );
  expect(agent({})).toEqual({ provider: null, model: null, effort: null, replaced: false });
  expect(agent({ model: "Sonnet 5.6", effort: "LOW" })).toEqual({
    provider: "claude",
    model: sonnet.id,
    effort: "low",
    replaced: false,
  });
  expect(agent({ model: sonnet.id, effort: "ultra" })).toMatchObject({
    model: sonnet.id,
    effort: null,
    replaced: true,
  });
  expect(agent({ provider: "codex", model: sonnet.id })).toEqual({
    provider: "codex",
    model: null,
    effort: null,
    replaced: true,
  });
  expect(agent({ provider: "opencode" })).toMatchObject({ provider: null, replaced: true });
});

test.each([
  ["a task that isn't listed", ["Missing"], "isn't in the list"],
  ["a title two tasks share", ["Twin"], "two tasks have that title"],
  ["a loop", ["Second"], "These tasks wait for each other: “First”, “Second”"],
])("refuses a plan that depends on %s", async (_name, dependsOn, message) => {
  const f = setup();
  await f.finish("The plan");
  await f.delegate();
  await f.finish(
    block({
      tasks: [
        { title: "First", prompt: "A", dependsOn },
        { title: "Second", prompt: "B", dependsOn: ["First"] },
        { title: "Twin", prompt: "C" },
        { title: "Twin", prompt: "D" },
      ],
    }),
  );
  expect(f.events("run.exited").at(-1)!.message).toContain(message);
  expect(f.drafts()).toEqual([]);
  expect(f.epics.list({}).epics).toEqual([]);
});

test("asks for epic details only when there will be a new epic", () => {
  expect(delegateInstruction({ epic: "new", models: [sonnet] }, false)).toContain('"notes"');
  const text = delegateInstruction({ epic: null, models: [] }, false);
  expect(text).not.toContain('"notes"');
  expect(text).toContain("user's defaults");
});

function setup({ general = false } = {}) {
  const db = openDatabase(":memory:");
  databases.push(db);
  migrate(db, migrations);
  const deviceId = uuidv7();
  const projectId = general ? GENERAL_PROJECT_ID : uuidv7();
  createProjectsRepository(db).insert(
    {
      id: projectId,
      name: "Repo",
      defaultBranch: null,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
      deviceId,
    },
    { projectId, deviceId, repoPath: "/fixture/repo", extraDirectoryPaths: [], updatedAt: 1 },
  );
  const tasks = createTasksService(db, deviceId);
  const settings = createSettingsService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, settings);
  const permissions = createExecutionPermissions(db, tasks, settings, store);
  const replies = createTaskRepliesService(db, deviceId, tasks);
  const epics = createEpicsService(db, deviceId, tasks);
  const started: {
    request: SessionRequest;
    event: (event: SessionEvent) => void;
    finish: (result: SessionResult) => void;
  }[] = [];
  const report = vi.fn();
  const dispatcher = createDispatcher(
    store,
    {
      start(request, event) {
        let finish!: (result: SessionResult) => void;
        const done = new Promise<SessionResult>((resolve) => (finish = resolve));
        started.push({ request, event, finish });
        return { done, cancel: vi.fn() };
      },
    },
    report,
    permissions,
  );
  const catalog = vi.fn(async (provider: string): Promise<AgentCatalog> => {
    const model = [sonnet, luna].find((item) => item.provider === provider);
    if (!model) throw new Error("Not installed");
    return {
      provider: model.provider,
      models: [
        {
          id: model.id,
          label: model.label,
          isDefault: true,
          supportedEfforts: model.efforts,
          defaultEffort: null,
        },
      ],
    };
  });
  const request = createDelegationRequests(tasks, settings, permissions, replies, catalog);
  const { id } = tasks.create({ projectId, provider: "claude", title: "Plan search", body: "Go" });
  tasks.update({ id, status: "queued" });
  dispatcher.tick();
  const f = {
    db,
    id,
    projectId,
    tasks,
    settings,
    permissions,
    replies,
    epics,
    started,
    report,
    dispatcher,
    catalog,
    delegate: async (epic: DelegateEpic = "new", message = "") => {
      await request({ taskId: id, epic, message });
      dispatcher.tick();
    },
    async finish(message: string, result: Partial<SessionResult> = {}) {
      const { event, finish } = started.at(-1)!;
      event({ kind: "agent.message", message });
      finish({ ok: true, cancelled: false, message, ...result });
      await new Promise((resolve) => setImmediate(resolve));
    },
    drafts: () => tasks.list({ projectId }).filter((task) => task.id !== id),
    events: (kind: string): Event[] =>
      createEventsRepository(db)
        .list({ taskId: id })
        .filter((event) => event.kind === kind),
  };
  started[0]!.event({ kind: "run.session", message: "Started", sessionId: "session-1" });
  return f;
}

test("creates an ordered set of editable drafts in a new epic, and lists them", async () => {
  const f = setup();
  await f.finish("The plan");
  await f.delegate("new", "Keep the schema separate");

  const { request } = f.started[1]!;
  expect(request).toMatchObject({ resumeSessionId: "session-1", proposal: "required" });
  expect(request.prompt).toMatch(/^Split this work into draft tasks in a new epic\.\n\nKeep the/);
  expect(request.prompt).toContain("model `claude-sonnet-5-6` (Sonnet 5.6), effort low, high");
  // Only what the user asked is in the conversation.
  expect(f.events("user.message")[0]!.message).toBe(
    "Split this work into draft tasks in a new epic.\n\nKeep the schema separate",
  );

  await f.finish(`Three parts.\n\n${block()}`);
  const [epic] = f.epics.list({}).epics;
  expect(epic).toMatchObject({
    title: "Search",
    body: `Schema first.\n\nPlanned in ${formatTaskReference(f.id)}`,
  });
  // Oldest first, which is the order the queue starts them in.
  const drafts = f.drafts();
  expect(drafts).toMatchObject([
    { title: "Add the index", provider: "claude", model: sonnet.id, effortLevel: "low" },
    { title: "Write docs", provider: null, model: null, effortLevel: null },
    { title: "Add [the] box", provider: "codex", model: null, effortLevel: null },
  ]);
  expect(drafts.map(({ dependsOn }) => dependsOn)).toEqual([[], [], [drafts[0]!.id]]);
  // The board shows the latest activity first, so the first task is on top.
  expect([...drafts].sort((a, b) => b.updatedAt - a.updatedAt)).toEqual(drafts);
  for (const draft of drafts) {
    expect(draft).toMatchObject({ status: "draft", epicId: epic!.id });
    expect(draft.body).toContain(formatEpicReference(epic!.id));
  }
  expect(f.started).toHaveLength(2);

  expect(f.tasks.get(f.id).status).toBe("pending_approval");
  expect(f.events("run.exited").at(-1)!.message).toBe("Three parts.");
  expect(f.events("agent.message").at(-1)!.message).toBe("Three parts.");
  const list = f.events("task.delegated")[0]!.message!;
  expect(list).toContain(`Created 3 draft tasks in [Search](${formatEpicReference(epic!.id)})`);
  expect(list).toContain(
    `1. [Add the index](${formatTaskReference(drafts[0]!.id)}) · Claude Sonnet 5.6 · low`,
  );
  expect(list).toContain("**Step 2**\n\n3. [Add \\[the\\] box]");
  expect(list).toMatch(/Codex · after 1$/);
  expect(list).toContain("default agent · the suggested choice isn't available");
});

test("uses the task's own epic, or none", async () => {
  const f = setup();
  const { epic } = f.epics.create({ projectId: f.projectId, title: "Launch", body: "Notes" });
  f.epics.setTask({ taskId: f.id, epicId: epic.id });
  await f.finish("The plan");
  await f.delegate("current");
  await f.finish(block());
  expect(f.drafts().every((task) => task.epicId === epic.id)).toBe(true);
  expect(f.epics.list({}).epics).toEqual([epic]);
  expect(f.events("run.exited").at(-1)!.message).toBe("Split the work into draft tasks.");

  const alone = setup();
  await alone.finish("The plan");
  await alone.delegate("none");
  await alone.finish(block());
  expect(alone.epics.list({}).epics).toEqual([]);
  expect(alone.drafts()).toHaveLength(3);
  expect(alone.drafts().every((task) => !task.epicId)).toBe(true);
  expect(alone.drafts()[0]!.body).toContain(formatTaskReference(alone.id));
});

test("offers only visible, installed models, and refuses an epic in General", async () => {
  const f = setup();
  f.settings.update({
    scope: "app",
    projectId: null,
    key: visibilityKey,
    value: { disabledProviders: ["codex"] },
  });
  await f.finish("The plan");
  await f.delegate();
  expect(f.catalog.mock.calls.map(([provider]) => provider)).toEqual([
    "claude",
    "grok",
    "antigravity",
  ]);
  expect(f.started[1]!.request.prompt).not.toContain(luna.id);

  const general = setup({ general: true });
  await general.finish("The plan");
  await expect(general.delegate("new")).rejects.toThrow("General has no epics");
  await expect(general.delegate("current")).rejects.toThrow("General has no epics");
  await general.delegate("none");
  await general.finish(block());
  expect(general.drafts()).toHaveLength(3);
});

test("a reply without a usable list creates nothing, and a retry asks again", async () => {
  const f = setup();
  await f.finish("The plan");
  await f.delegate();
  await f.finish("<bottleneck-tasks>\n{\n</bottleneck-tasks>");
  expect(f.drafts()).toEqual([]);
  expect(f.epics.list({}).epics).toEqual([]);
  expect(f.tasks.get(f.id)).toMatchObject({ status: "needs_input", needsInputReason: "question" });
  expect(f.events("run.exited").at(-1)!.message).toContain("No draft tasks were created");

  f.tasks.update({ id: f.id, status: "queued" });
  f.dispatcher.tick();
  expect(f.started[2]!.request.proposal).toBe("required");
  expect(f.started[2]!.request.prompt).toContain("Split this work into draft tasks");
  await f.finish(block());
  expect(f.drafts()).toHaveLength(3);

  // The request is finished, so the next reply is an ordinary one.
  f.replies.submit({ id: f.id, message: "Thanks" });
  f.dispatcher.tick();
  expect(f.started[3]!.request.prompt).toBe("Thanks");
  expect(f.started[3]!.request).not.toHaveProperty("proposal");
});

test("a reply after a failed split may ask for something else", async () => {
  const f = setup();
  await f.finish("The plan");
  await f.delegate();
  await f.finish("Should the docs be separate?");
  expect(f.tasks.get(f.id).status).toBe("needs_input");
  f.replies.submit({ id: f.id, message: "Never mind, do it here" });
  f.dispatcher.tick();
  expect(f.started[2]!.request.proposal).toBe("optional");
  await f.finish("Implemented.");
  expect(f.tasks.get(f.id).status).toBe("pending_approval");
  expect(f.events("run.exited").at(-1)!.message).toBe("Implemented.");
  expect(f.drafts()).toEqual([]);
});

test("a failure partway through leaves no epic or drafts behind", async () => {
  const f = setup();
  await f.finish("The plan");
  await f.delegate();
  f.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON tasks WHEN NEW.title = 'Add the index' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  await f.finish(block());
  expect(f.drafts()).toEqual([]);
  expect(f.epics.list({}).epics).toEqual([]);
  expect(f.events("task.delegated")).toEqual([]);
  expect(f.events("run.exited").at(-1)!.message).toContain("disk full");
  expect(f.tasks.get(f.id).status).toBe("needs_input");
  expect(f.report).not.toHaveBeenCalled();
});

const review = {
  key: "plan",
  kind: "question" as const,
  title: "Claude finished planning",
  detail: "The plan",
  canAllow: false,
  questions: [
    {
      id: "plan",
      header: "Plan",
      question: "Approve this plan?",
      options: [{ label: "Approve with Auto", description: "" }],
      multiSelect: false,
      allowsOther: true,
      secret: false,
    },
  ],
  planModes: { "Approve with Auto": "auto" },
};

test.each([false, true])("sets a plan aside without approving it (paused: %s)", async (paused) => {
  const f = setup();
  await f.finish("Ready to plan");
  await f.permissions.setMode(f.id, "plan");
  f.replies.submit({ id: f.id, message: "Plan it" });
  f.dispatcher.tick();
  const { permissions } = f.started[1]!.request;
  permissions!.ready("plan", true);
  const answer = permissions!.ask(review);
  if (paused) {
    f.tasks.update({ id: f.id, status: "needs_input", needsInputReason: "question" });
    f.dispatcher.tick();
    await f.finish("Paused", { ok: false, cancelled: true });
  }
  await f.delegate();
  const decision = await answer;
  expect(decision.decision).toBe("deny");
  expect(f.permissions.get(f.id).requests).toEqual([]);
  if (!paused) {
    expect(decision.note).toContain("End your turn now");
    expect(f.started).toHaveLength(2);
    await f.finish("OK");
  }
  expect(f.started).toHaveLength(3);
  expect(f.started[2]!.request).toMatchObject({ permissionMode: "plan", proposal: "required" });
  expect(f.started[2]!.request.prompt).toMatch(/^Split this work/);
  await f.finish(block());
  expect(f.drafts()).toHaveLength(3);
  expect(f.permissions.get(f.id).selectedMode).toBe("plan");
});

test("other requests have to be answered first", async () => {
  const f = setup();
  const { permissions } = f.started[0]!.request;
  permissions!.ready("manual", true);
  void permissions!.ask({ ...review, planModes: {} });
  await expect(f.delegate()).rejects.toThrow("Answer the agent's request first");
  expect(f.events("user.message")).toEqual([]);
  expect(f.permissions.get(f.id).requests).toHaveLength(1);
});
