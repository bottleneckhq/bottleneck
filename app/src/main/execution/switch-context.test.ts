import { uuidv7 } from "#schema";
import { afterEach, describe, expect, test } from "vitest";

import { switchPreferenceKey } from "../../shared/agent-switch.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createSettingsService } from "../services/settings.js";
import { createTasksService } from "../services/tasks.js";
import type { Price } from "../usage/prices.js";
import { saveCache, savedCache } from "./resume-cache.js";
import { createExecutionStore } from "./store.js";
import { sessionState, switchChoices, type SwitchInput } from "./switch-context.js";
import { createSwitchOptions } from "./switch-options.js";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const opus: Price = { input: 4, output: 20, cache_read: 0.2, cache_write: 5 };
const sol: Price = { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 };

function input(changes: Partial<SwitchInput> = {}): SwitchInput {
  return {
    preference: "balanced",
    from: { provider: "claude", price: opus },
    to: { provider: "claude", price: opus },
    summarizable: { contextTokens: 150_000, warm: true },
    resumable: { contextTokens: 150_000, warm: true, onTargetModel: false, promptTokens: 0 },
    recentTokens: 3_000,
    exchangeTokens: 1_000,
    ...changes,
  };
}

describe("the balanced choice", () => {
  const small = 60_000;
  const large = 60_001;
  test.each([
    // Same agent, or back to an earlier session.
    [true, small, true, "full"],
    [true, small, false, "full"],
    [true, small, null, "full"],
    [true, large, true, "summary"],
    [true, large, false, "full"],
    [true, large, null, "full"],
    [true, null, null, "full"],
    // Another agent.
    [false, small, true, "summary"],
    [false, small, false, "new"],
    [false, small, null, "new"],
    [false, large, true, "summary"],
    [false, large, false, "new"],
    [false, null, null, "new"],
  ] as const)(
    "resumable %s, %s tokens, warm %s: %s",
    (canResume, contextTokens, warm, preselected) => {
      const session = { contextTokens, warm };
      expect(
        switchChoices(
          input({
            summarizable: session,
            resumable: canResume ? { ...session, onTargetModel: false, promptTokens: 0 } : null,
          }),
        ).preselected,
      ).toBe(preselected);
    },
  );

  test("continues an earlier session whose cache still works, whatever its size", () => {
    const resumable = {
      contextTokens: 400_000,
      warm: true,
      onTargetModel: true,
      promptTokens: 500,
    };
    const { choices, preselected } = switchChoices(input({ resumable }));
    expect(preselected).toBe("full");
    expect(choices[0]).toMatchObject({ uncachedTokens: 500, cachedTokens: 400_000 });
  });

  test("never picks a summary the previous agent can't write", () => {
    const { choices, preselected } = switchChoices(input({ summarizable: null }));
    expect(preselected).toBe("full");
    expect(choices.map(({ context }) => context)).toEqual(["full", "new"]);
  });
});

test("the other settings keep the most or spend the least", () => {
  const most = (changes: Partial<SwitchInput>) =>
    switchChoices(input({ preference: "most", ...changes })).preselected;
  expect(most({})).toBe("full");
  expect(most({ resumable: null })).toBe("summary");
  expect(most({ resumable: null, summarizable: null })).toBe("new");
  expect(switchChoices(input({ preference: "least" })).preselected).toBe("new");
});

test("costs count Claude's one-hour cache writes at twice the input price", () => {
  const cost = (changes: Partial<SwitchInput>) =>
    switchChoices(input(changes)).choices.map(({ costUsd }) => costUsd);
  const [full, warm, recent] = cost({});
  expect(full).toBeCloseTo(1.2); // 150K × $8
  expect(warm).toBeCloseTo(0.03 + 0.03 + 0.02); // read 150K, write 1.5K, then send 2.5K
  expect(recent).toBeCloseTo(0.024);
  const [, cold] = cost({ summarizable: { contextTokens: 150_000, warm: false } });
  expect(cold).toBeCloseTo(1.2 + 0.03 + 0.02);
  // Codex pays the listed write price.
  const [codex] = cost({ to: { provider: "codex", price: sol } });
  expect(codex).toBeCloseTo(0.375);
});

test("a cost is unknown without a size or price", () => {
  const unknown = { contextTokens: null, warm: null };
  const { choices } = switchChoices(
    input({
      to: { provider: "grok", price: null },
      summarizable: unknown,
      resumable: { ...unknown, onTargetModel: false, promptTokens: 0 },
    }),
  );
  expect(choices).toMatchObject([
    { context: "full", uncachedTokens: null, costUsd: null },
    { context: "summary", uncachedTokens: null, costUsd: null },
    { context: "new", uncachedTokens: 3_000, costUsd: null },
  ]);
});

test("a session's cache is warm until its reported or usual lifetime ends", () => {
  const claude = { contextTokens: 9, recacheTokens: 9, expiresAt: 1_000 };
  expect(sessionState(claude, 999).warm).toBe(true);
  expect(sessionState(claude, 1_000).warm).toBe(false);
  expect(sessionState({ ...claude, expiresAt: null }, 0).warm).toBe(null);
  const codex = { contextTokens: 9, cachedTokens: 9, observedAt: 0, expiresAt: null };
  expect(sessionState(codex, 3_599_999).warm).toBe(true);
  expect(sessionState(codex, 3_600_000).warm).toBe(false);
  expect(sessionState(null, 0)).toEqual({ contextTokens: null, warm: null });
});

test("options describe a task's own sessions, the setting, and the saved choice", async () => {
  const db = openDatabase(":memory:");
  databases.push(db);
  migrate(db, migrations);
  const deviceId = uuidv7();
  const tasks = createTasksService(db, deviceId);
  const settings = createSettingsService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, settings);
  const projectId = uuidv7();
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
  const { id } = tasks.create({ projectId, title: "Search", body: "Add a search box." });
  const now = Date.now();
  const options = createSwitchOptions(
    db,
    deviceId,
    tasks,
    settings,
    {
      get: async () => ({
        source: "bundled",
        updatedAt: 0,
        find: (_vendor, model) =>
          model === "opus-test" ? opus : model === "sol-test" ? sol : null,
      }),
    },
    async (task, provider, session) => savedCache(db, task.id, deviceId, provider, session) ?? null,
    () => now,
  );
  const codex = { taskId: id, provider: "codex", model: "sol-test", defaultModel: null } as const;
  expect(await options(codex)).toBeNull();

  tasks.update({ id, provider: "claude", model: "opus-test", status: "queued" });
  const { run } = store.start(tasks.get(id));
  store.event(run.id, { kind: "run.session", message: "Started", sessionId: "claude-1" });
  store.finish(run.id, { ok: true, cancelled: false, message: "Added it" });
  const cache = { model: "opus-test", contextTokens: 150_000, reads: 0, writes: 0 };
  saveCache(
    db,
    { ...run, sessionId: "claude-1" },
    { ...cache, lifetimeMs: 3_600_000 },
    now - 60_000,
  );
  expect(await options(codex)).toMatchObject({
    choices: [{ context: "summary", cachedTokens: 150_000 }, { context: "new" }],
    preselected: "summary",
    saved: null,
    earlierSession: false,
  });
  // The agent's reported default prices a task that leaves the model to it.
  const [, byDefault] = (await options({ ...codex, model: null, defaultModel: "sol-test" }))!
    .choices;
  expect(byDefault?.costUsd).toBeGreaterThan(0);
  expect(
    await options({ taskId: id, provider: "claude", model: "other", defaultModel: null }),
  ).toMatchObject({
    choices: [{ context: "full", uncachedTokens: 150_000 }, {}, {}],
    earlierSession: false,
  });

  settings.update({ scope: "app", projectId: null, key: switchPreferenceKey, value: "least" });
  tasks.update({ id, provider: "codex", model: "sol-test", context: "summary" });
  expect(await options(codex)).toMatchObject({ preselected: "new", saved: "summary" });

  tasks.update({ id, status: "queued" });
  const second = store.start(tasks.get(id)).run;
  store.event(second.id, { kind: "run.session", message: "Started", sessionId: "codex-1" });
  store.finish(second.id, { ok: true, cancelled: false, message: "Moved it" });
  expect(
    await options({ taskId: id, provider: "claude", model: "opus-test", defaultModel: null }),
  ).toMatchObject({
    choices: [{ context: "full", cachedTokens: 150_000 }, { context: "summary" }, {}],
    earlierSession: true,
  });
  // Leaving the model to the agent is the same model when that is its default.
  expect(
    await options({ taskId: id, provider: "claude", model: null, defaultModel: "opus-test" }),
  ).toMatchObject({ choices: [{ context: "full", cachedTokens: 150_000 }, {}, {}] });
});
