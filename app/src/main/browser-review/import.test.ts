import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vitest";

import { openDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createAttachmentsService } from "../services/attachments.js";
import { createProjectsService } from "../services/projects.js";
import { createSettingsService } from "../services/settings.js";
import { createTasksService } from "../services/tasks.js";
import { createBrowserReviewImport } from "./import.js";

test("browser review queues once with current project defaults and durable image references", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bottleneck-browser-review-"));
  const db = openDatabase(":memory:");
  try {
    migrate(db, migrations);
    const deviceId = getOrCreateDeviceId(db);
    const projects = createProjectsService(db, deviceId);
    const project = await projects.create({ name: "Brochure site", repoPath: dir });
    createSettingsService(db, deviceId).update({
      scope: "project",
      projectId: project.id,
      key: "agent.defaults",
      value: { provider: "claude", model: "sonnet", effortLevel: "high" },
    });
    const attachments = createAttachmentsService(
      db,
      deviceId,
      join(dir, "images"),
      (data, mediaType) => ({ data, mediaType }),
    );
    const tasks = createTasksService(db, deviceId, Date.now, attachments);
    const onQueued = vi.fn();
    const importer = createBrowserReviewImport({ db, projects, tasks, attachments, onQueued });
    expect(importer({ version: 1, operation: "projects" })).toEqual({
      projects: [{ id: project.id, name: project.name }],
    });

    const submission = {
      version: 1,
      operation: "submit",
      submissionId: randomUUID(),
      projectId: project.id,
      title: "Page review",
      body: "Make the pricing CTA more readable",
      images: [{ filename: "pricing.png", dataUrl: "data:image/png;base64,QUJD" }],
    };

    const result = importer(submission);
    expect(importer(submission)).toEqual(result);
    expect(importer.bind(null, { ...submission, body: "Changed review" })).toThrow(
      "different review",
    );
    expect(onQueued).toHaveBeenCalledTimes(1);
    const [task] = tasks.list();
    expect(result).toEqual({ taskId: task?.id });
    expect(task).toMatchObject({
      status: "queued",
      provider: "claude",
      model: "sonnet",
      effortLevel: "high",
    });
    expect(attachments.list(task!.id)).toMatchObject([{ filename: "pricing.png" }]);

    expect(() =>
      importer({
        ...submission,
        submissionId: randomUUID(),
        images: [{ filename: "invalid.png", dataUrl: "invalid" }],
      }),
    ).toThrow("Only PNG");
    expect(tasks.list()).toHaveLength(1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
