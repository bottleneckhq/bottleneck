import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient, operations, type ApiRequest } from "#api";
import { uuidv7 } from "#schema";
import { afterEach, expect, test, vi } from "vitest";

import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createSettingsService } from "./settings.js";
import {
  composerAgent,
  createComposerDraftStorage,
  createDraftAutosave,
  restoreComposerDraft,
  type ComposerDraft,
} from "../../renderer/src/board/composer-draft.js";

const databases = new Set<Database>();
const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const db of databases) db.close();
  databases.clear();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function setup(path = ":memory:", beforeRequest = async (_request: ApiRequest) => {}) {
  const db = openDatabase(path);
  databases.add(db);
  migrate(db, migrations);
  const settings = createSettingsService(db, getOrCreateDeviceId(db));
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (request) => {
      await beforeRequest(request);
      if (request.operation === "settings.get")
        return { setting: settings.get(operations["settings.get"].input.parse(request.input)) };
      if (request.operation === "settings.update")
        return {
          setting: settings.update(operations["settings.update"].input.parse(request.input)),
        };
      throw new Error(`Unexpected operation: ${request.operation}`);
    },
  });
  return { db, client, storage: createComposerDraftStorage(client) };
}

const draft: ComposerDraft = {
  projectId: uuidv7(),
  body: "An unfinished prompt\n  with whitespace and context…",
  provider: "codex",
  model: "saved-model",
  effortLevel: "high",
  chosen: { provider: true, model: true, effortLevel: true },
};

test("restores the unsent prompt, project, and agent preferences after reopening SQLite", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bottleneck-composer-"));
  directories.push(directory);
  const path = join(directory, "bottleneck.db");
  const first = setup(path);
  await first.storage.save(draft);
  first.db.close();
  databases.delete(first.db);

  const second = setup(path);
  expect(await second.storage.load()).toEqual(draft);
  await second.storage.save(null);
  expect(await createComposerDraftStorage(second.client).load()).toBeNull();
});

test("remembers the last created task's project after clearing the prompt and restarting", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bottleneck-composer-project-"));
  directories.push(directory);
  const path = join(directory, "bottleneck.db");
  const first = setup(path);
  await first.storage.saveLastProject(uuidv7());
  await first.storage.save(draft);
  await Promise.all([first.storage.saveLastProject(draft.projectId), first.storage.save(null)]);
  first.db.close();
  databases.delete(first.db);

  const second = setup(path);
  const saved = await second.storage.load();
  const lastProjectId = await second.storage.loadLastProject();
  expect(saved).toBeNull();
  expect(lastProjectId).toBe(draft.projectId);
  const projects = [{ id: uuidv7() }, { id: draft.projectId }];
  expect(restoreComposerDraft(saved, lastProjectId, projects, projects[0]!.id)).toEqual({
    projectId: draft.projectId,
    body: "",
    provider: "codex",
    model: "",
    effortLevel: "",
  });

  // Changing or closing an unsent prompt must not change the last created project.
  const unsent = { ...draft, projectId: projects[0]!.id };
  await second.storage.save(unsent);
  expect(await second.storage.loadLastProject()).toBe(draft.projectId);
  expect(restoreComposerDraft(await second.storage.load(), lastProjectId, projects, "")).toEqual(
    unsent,
  );
});

test("skips unavailable projects when restoring the composer", () => {
  const projects = [{ id: uuidv7() }, { id: uuidv7() }];
  const lastProjectId = projects[1]!.id;
  expect(restoreComposerDraft(draft, lastProjectId, projects, "")).toEqual({
    ...draft,
    projectId: lastProjectId,
  });
  expect(restoreComposerDraft(null, "deleted", projects, lastProjectId).projectId).toBe(
    lastProjectId,
  );
  expect(restoreComposerDraft(null, "deleted", projects, "deleted").projectId).toBe(
    projects[0]!.id,
  );
  expect(restoreComposerDraft(null, null, [], "").projectId).toBe("");
});

test("previews current defaults until the user chooses an agent", async () => {
  const { storage } = setup();
  const defaults = { provider: "claude", model: "current-model", effortLevel: "high" } as const;
  const restored = restoreComposerDraft(null, null, [{ id: draft.projectId }], "", defaults);
  expect(restored).toEqual({
    projectId: draft.projectId,
    body: "",
    ...defaults,
  });
  expect(composerAgent(restored)).toEqual({ provider: "", model: "", effortLevel: "" });
  await storage.save({ ...restored, body: "Use the defaults" });
  const changed = { provider: "codex", model: "different-model", effortLevel: "low" } as const;
  expect(
    restoreComposerDraft(await storage.load(), null, [{ id: draft.projectId }], "", changed),
  ).toEqual({ projectId: draft.projectId, body: "Use the defaults", ...changed });
});

test("keeps chosen agent fields, including explicit CLI defaults, after reopening", async () => {
  const { storage } = setup();
  const defaults = { provider: "claude", model: "current-model", effortLevel: "high" } as const;
  const chosen = { ...draft, model: "", effortLevel: "" };
  await storage.save(chosen);
  const restored = restoreComposerDraft(
    await storage.load(),
    null,
    [{ id: draft.projectId }],
    "",
    defaults,
  );
  expect(restored).toEqual(chosen);
  expect(composerAgent(restored)).toEqual({ provider: "codex", model: "", effortLevel: "" });
});

test("treats older saved prompts without a choice as unchosen", () => {
  const defaults = { provider: "claude", model: "current-model", effortLevel: "high" } as const;
  const older = { ...draft, chosen: {} };
  expect(restoreComposerDraft(older, null, [], "", defaults)).toMatchObject({
    body: draft.body,
    ...defaults,
  });
});

test("debounces continuous typing and saves only the latest prompt and selections", async () => {
  vi.useFakeTimers();
  const writes: unknown[] = [];
  const { storage } = setup(":memory:", async (request) => {
    if (request.operation === "settings.update")
      writes.push(operations["settings.update"].input.parse(request.input).value);
  });
  const onSaved = vi.fn();
  const autosave = createDraftAutosave(storage, onSaved);
  autosave.schedule(draft);
  await vi.advanceTimersByTimeAsync(400);
  const latest = { ...draft, body: "The latest prompt", model: "latest-model", effortLevel: "low" };
  autosave.schedule(latest);
  await vi.advanceTimersByTimeAsync(499);
  expect(writes).toEqual([]);
  expect(onSaved).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(writes).toEqual([latest]);
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(null);
  expect(await storage.load()).toEqual(latest);
});

test("flushes the latest edit on close before the next composer loads", async () => {
  vi.useFakeTimers();
  const { storage } = setup();
  const autosave = createDraftAutosave(storage, vi.fn());
  autosave.schedule(draft);
  autosave.schedule({ ...draft, body: "Closing before the debounce finishes" });
  const flushed = autosave.flush();
  expect(await storage.load()).toEqual({ ...draft, body: "Closing before the debounce finishes" });
  await flushed;
  expect(vi.getTimerCount()).toBe(0);
});

test("clearing after creation cancels pending edits so they cannot restore a stale prompt", async () => {
  vi.useFakeTimers();
  const { storage } = setup();
  const onSaved = vi.fn();
  const autosave = createDraftAutosave(storage, onSaved);
  autosave.schedule(draft);
  await autosave.clear();
  await autosave.flush();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await storage.load()).toBeNull();
  expect(onSaved).not.toHaveBeenCalled();
});

test("an older save finishing does not hide the spinner for a newer pending edit", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  const { storage } = setup(":memory:", async (request) => {
    if (request.operation === "settings.update" && ++writes === 1) await gate;
  });
  const onSaved = vi.fn();
  const autosave = createDraftAutosave(storage, onSaved);
  autosave.schedule(draft);
  const first = autosave.flush();
  autosave.schedule({ ...draft, body: "Keep the spinner active" });
  release();
  await first;
  expect(onSaved).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(null);
});

test("debounced save failures are reported and subsequent edits can save", async () => {
  vi.useFakeTimers();
  let fail = true;
  const { storage } = setup(":memory:", async (request) => {
    if (request.operation === "settings.update" && fail) {
      fail = false;
      throw new Error("Disk unavailable");
    }
  });
  const onSaved = vi.fn();
  const autosave = createDraftAutosave(storage, onSaved);
  autosave.schedule(draft);
  await vi.advanceTimersByTimeAsync(500);
  expect(onSaved).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Disk unavailable" }),
  );
  autosave.schedule({ ...draft, body: "Retry by editing" });
  await vi.advanceTimersByTimeAsync(500);
  expect(onSaved).toHaveBeenLastCalledWith(null);
  expect(await storage.load()).toEqual({ ...draft, body: "Retry by editing" });
});

test("tolerates missing or malformed remembered project settings", async () => {
  const { client, storage } = setup();
  expect(await storage.loadLastProject()).toBeNull();
  for (const value of [null, 42, {}, []]) {
    await client.call("settings.update", {
      scope: "app",
      projectId: null,
      key: "ui.taskComposer.lastProject",
      value,
    });
    expect(await storage.loadLastProject()).toBeNull();
  }
});

test("keeps rapid edits and clearing after creation in order before reopening the composer", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes: unknown[] = [];
  const { client, storage } = setup(":memory:", async (request) => {
    if (request.operation !== "settings.update") return;
    writes.push(operations["settings.update"].input.parse(request.input).value);
    if (writes.length === 1) await gate;
  });
  const first = storage.save(draft);
  const second = storage.save({ ...draft, body: "The latest edit" });
  const cleared = storage.save(null);
  const reopened = storage.load();
  await Promise.resolve();
  expect(writes).toEqual([draft]);
  release();
  await Promise.all([first, second, cleared]);
  expect(writes).toEqual([draft, { ...draft, body: "The latest edit" }, null]);
  expect(await reopened).toBeNull();
  expect(await createComposerDraftStorage(client).load()).toBeNull();
});

test("reports a failed save and still persists subsequent edits", async () => {
  let fail = true;
  const { storage } = setup(":memory:", async (request) => {
    if (request.operation === "settings.update" && fail) {
      fail = false;
      throw new Error("Disk unavailable");
    }
  });
  const failed = storage.save(draft);
  const retry = storage.save({ ...draft, body: "Kept writing" });
  await expect(failed).rejects.toThrow("Disk unavailable");
  await retry;
  expect(await storage.load()).toEqual({ ...draft, body: "Kept writing" });
});

test("tolerates missing or malformed saved preferences without losing a recoverable prompt", async () => {
  const { client, storage } = setup();
  expect(await storage.load()).toBeNull();
  for (const value of [null, "bad", {}, { body: 123, projectId: draft.projectId }]) {
    await client.call("settings.update", {
      scope: "app",
      projectId: null,
      key: "ui.taskComposer",
      value,
    });
    expect(await storage.load()).toBeNull();
  }
  await client.call("settings.update", {
    scope: "app",
    projectId: null,
    key: "ui.taskComposer",
    value: { body: draft.body, projectId: draft.projectId, provider: "unknown", model: 42 },
  });
  expect(await storage.load()).toEqual({
    projectId: draft.projectId,
    body: draft.body,
    provider: "",
    model: "",
    effortLevel: "",
  });
});

test("restores a chosen or new epic and ignores malformed ones", async () => {
  const { client, storage } = setup();
  const projects = [{ id: draft.projectId }];
  const defaults = { provider: "claude", model: null, effortLevel: null } as const;
  for (const epic of [
    { projectId: draft.projectId, id: uuidv7(), title: "Onboarding" },
    { projectId: draft.projectId, title: "New epic" },
  ]) {
    const unchosen = { projectId: draft.projectId, body: "Prompt", provider: "", model: "" };
    await storage.save({ ...unchosen, effortLevel: "", epic });
    expect(restoreComposerDraft(await storage.load(), null, projects, "", defaults).epic).toEqual(
      epic,
    );
  }
  for (const epic of ["Onboarding", { title: "No project" }, { projectId: "a", title: " " }]) {
    await client.call("settings.update", {
      scope: "app",
      projectId: null,
      key: "ui.taskComposer",
      value: { projectId: draft.projectId, body: "Prompt", epic },
    });
    expect(await storage.load()).not.toHaveProperty("epic");
  }
});

test("starts in the open epic unless there is an unsent prompt", () => {
  const epic = { projectId: uuidv7(), id: uuidv7(), title: "Onboarding" };
  const projects = [{ id: draft.projectId }, { id: epic.projectId }];
  const restore = (saved: ComposerDraft | null, available = projects) =>
    restoreComposerDraft(saved, draft.projectId, available, "", undefined, epic);
  expect(restore(null)).toMatchObject({ projectId: epic.projectId, epic });
  expect(restore({ ...draft, body: " " })).toMatchObject({ projectId: epic.projectId, epic });
  expect(restore(draft)).toEqual(draft);
  expect(restore(null, projects.slice(0, 1))).not.toHaveProperty("epic");
});
