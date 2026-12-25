import { mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { uuidv7 } from "#schema";

import { composerDraftKey, replyDraftKeyPrefix } from "../../shared/prompt-drafts.js";
import { openDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createExecutionStore } from "../execution/store.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createAttachmentsService } from "./attachments.js";
import { createProjectsService } from "./projects.js";
import { createSettingsService } from "./settings.js";
import { createTasksService } from "./tasks.js";

const DAY = 24 * 60 * 60 * 1000;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "bottleneck-attachments-"));
  const db = openDatabase(":memory:");
  cleanups.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  migrate(db, migrations);
  const deviceId = getOrCreateDeviceId(db);
  const clock = { now: Date.now() };
  const root = join(dir, "attachments");
  const attachments = createAttachmentsService(
    db,
    deviceId,
    root,
    (data, mediaType) => ({ data, mediaType }),
    () => clock.now,
  );
  const tasks = createTasksService(db, deviceId, () => clock.now, attachments);
  const settings = createSettingsService(db, deviceId, () => clock.now);
  const project = await createProjectsService(db, deviceId).create({
    name: "Images",
    repoPath: dir,
  });

  function upload() {
    const image = attachments.create({
      filename: "page.png",
      dataUrl: `data:image/png;base64,${Buffer.from("image").toString("base64")}`,
    });
    const time = new Date(clock.now);
    utimesSync(join(root, `${image.id}.png`), time, time);
    return image;
  }
  return {
    attachments,
    clock,
    db,
    project,
    settings,
    execution: createExecutionStore(db, deviceId, tasks, settings, () => clock.now, attachments),
    tasks,
    upload,
    taskWithImage() {
      const image = upload();
      const task = tasks.create({
        projectId: project.id,
        title: "Task",
        body: "",
        attachments: [image],
      });
      return { image, task };
    },
    files: () => readdirSync(root).sort(),
  };
}

test("saving and queueing a draft appends images to the first turn", async () => {
  const { attachments, execution, taskWithImage, tasks, upload } = await setup();
  const { task, image: original } = taskWithImage();
  const saved = upload();
  const queued = upload();

  const updated = tasks.update({ id: task.id, attachments: [saved] });
  expect(updated.updatedAt).toBeGreaterThan(task.updatedAt);
  expect(updated).not.toHaveProperty("attachments");
  expect(attachments.list(task.id).map(({ id }) => id)).toEqual([original.id, saved.id]);

  const ready = tasks.update({
    id: task.id,
    body: "Review the attached images",
    status: "queued",
    attachments: [queued],
  });
  expect(execution.start(ready).request.images?.map(({ path }) => basename(path))).toEqual(
    [original, saved, queued].map(({ id }) => `${id}.png`),
  );
  tasks.update({ id: task.id, status: "draft" });
  expect(() => tasks.update({ id: task.id, attachments: [upload()] })).toThrow("never started");
});

test("a failed draft image append rolls back the prompt, queue status, and new artifacts", async () => {
  const { attachments, taskWithImage, tasks, upload } = await setup();
  const { task, image } = taskWithImage();
  const pending = upload();
  const missing = { id: uuidv7(), filename: "missing.png" };

  expect(() =>
    tasks.update({
      id: task.id,
      body: "Updated",
      status: "queued",
      attachments: [pending, missing],
    }),
  ).toThrow("missing.png is no longer available");
  expect(tasks.get(task.id)).toEqual(task);
  expect(attachments.list(task.id).map(({ id }) => id)).toEqual([image.id]);

  const uploads = [pending, ...Array.from({ length: 8 }, upload)];
  tasks.update({ id: task.id, attachments: uploads });
  expect(() => tasks.update({ id: task.id, attachments: [upload()] })).toThrow("up to 10 images");
});

test("prune removes a legacy-deleted task's images only after a week", async () => {
  const { attachments, clock, db, taskWithImage, files } = await setup();
  const kept = taskWithImage();
  const removed = taskWithImage();
  const both = [`${kept.image.id}.png`, `${removed.image.id}.png`].sort();

  // The week runs from the deletion, not from when the image was added.
  clock.now += 30 * DAY;
  db.prepare("UPDATE tasks SET deleted_at = ? WHERE id = ?").run(clock.now, removed.task.id);
  attachments.prune();
  expect(files()).toEqual(both);

  clock.now += 6 * DAY;
  attachments.prune();
  expect(files()).toEqual(both);

  clock.now += 2 * DAY;
  attachments.prune();
  expect(files()).toEqual([`${kept.image.id}.png`]);
  expect(attachments.list(removed.task.id)).toHaveLength(1);
});

test("prune removes unsent uploads after a week", async () => {
  const { attachments, clock, upload, files } = await setup();
  const image = upload();

  clock.now += 6 * DAY;
  attachments.prune();
  expect(files()).toEqual([`${image.id}.png`]);

  clock.now += 2 * DAY;
  attachments.prune();
  expect(files()).toEqual([]);
});

test("prune keeps old uploads referenced by saved New task and reply drafts", async () => {
  const { attachments, clock, files, project, settings, taskWithImage, upload } = await setup();
  const composer = upload();
  const reply = upload();
  upload();
  const { task, image: sent } = taskWithImage();
  const app = { scope: "app", projectId: null } as const;
  const replyKey = `${replyDraftKeyPrefix}${task.id}`;
  settings.update({
    ...app,
    key: composerDraftKey,
    value: { body: "New task", projectId: project.id, attachments: [composer] },
  });
  settings.update({ ...app, key: replyKey, value: { body: "", attachments: [reply] } });

  clock.now += 8 * DAY;
  attachments.prune();
  expect(files()).toEqual([composer, reply, sent].map(({ id }) => `${id}.png`).sort());
  expect(attachments.read(reply.id)).toMatch(/^data:image\/png;base64,/);

  settings.update({ ...app, key: composerDraftKey, value: null });
  settings.update({ ...app, key: replyKey, value: { body: "Reply", attachments: [] } });
  attachments.prune();
  expect(files()).toEqual([`${sent.id}.png`]);
});

test.each(["archived", "legacy-deleted"])(
  "prune handles a %s task's sent and saved reply images",
  async (state) => {
    const { attachments, clock, db, files, settings, tasks, taskWithImage, upload } = await setup();
    const { task, image: sent } = taskWithImage();
    const reply = upload();
    settings.update({
      scope: "app",
      projectId: null,
      key: `${replyDraftKeyPrefix}${task.id}`,
      value: { body: "Reply", attachments: [reply] },
    });

    clock.now += 30 * DAY;
    if (state === "archived") tasks.archive(task.id);
    else db.prepare("UPDATE tasks SET deleted_at = ? WHERE id = ?").run(clock.now, task.id);
    attachments.prune();
    const images = [reply, sent].map(({ id }) => `${id}.png`).sort();
    expect(files()).toEqual(images);

    clock.now += 8 * DAY;
    attachments.prune();
    expect(files()).toEqual(state === "archived" ? images : []);
  },
);
