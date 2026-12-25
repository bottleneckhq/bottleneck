import { createHash } from "node:crypto";
import { statSync } from "node:fs";

import { operations } from "#api";
import { uuidV7Schema } from "#schema";
import { z } from "zod";

import { transaction, type Database } from "../db/connection.js";
import { ApiError } from "../ipc/router.js";
import type { AttachmentsService } from "../services/attachments.js";
import type { ProjectsService } from "../services/projects.js";
import type { TasksService } from "../services/tasks.js";

const requestSchema = z.discriminatedUnion("operation", [
  z.strictObject({ version: z.literal(1), operation: z.literal("projects") }),
  z.strictObject({
    version: z.literal(1),
    operation: z.literal("submit"),
    submissionId: z.uuidv4(),
    projectId: uuidV7Schema,
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(200_000),
    images: z.array(operations["attachments.create"].input).min(1).max(10),
  }),
]);

export function createBrowserReviewImport({
  db,
  projects,
  tasks,
  attachments,
  onQueued,
}: {
  db: Database;
  projects: ProjectsService;
  tasks: TasksService;
  attachments: AttachmentsService;
  onQueued: () => void;
}) {
  function hasLocalFolder(projectId: string) {
    const local = projects.localPaths(projectId);
    try {
      return Boolean(local && statSync(local.repoPath, { throwIfNoEntry: false })?.isDirectory());
    } catch {
      return false;
    }
  }

  return (input: unknown) => {
    const request = requestSchema.safeParse(input);
    if (!request.success) {
      throw new ApiError(
        "invalid_input",
        "Invalid review submission. Use up to 10 screenshots and reload the extension if the problem persists.",
      );
    }
    const value = request.data;
    if (value.operation === "projects") {
      return {
        projects: projects
          .list()
          .filter(({ id }) => hasLocalFolder(id))
          .map(({ id, name }) => ({ id, name })),
      };
    }
    // The receipt is local bookkeeping. It is committed with the task and its queue transition.
    const key = `browser_review:${value.submissionId}`;
    const fingerprint = createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const prior = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    if (prior) {
      const [hash, taskId] = String(prior["value"]).split(":");
      if (hash !== fingerprint)
        throw new ApiError("invalid_input", "This submission ID was used for a different review.");
      return { taskId };
    }
    const project = projects.get(value.projectId);
    if (!project || project.deletedAt !== null || !hasLocalFolder(value.projectId)) {
      throw new ApiError("invalid_input", "Choose a Bottleneck project with a folder on this Mac.");
    }
    const uploads = value.images.map((image) => attachments.create(image));
    const task = transaction(db, () => {
      const created = tasks.create({
        projectId: value.projectId,
        title: value.title,
        body: value.body,
        attachments: uploads,
      });
      const queued = tasks.update({ id: created.id, status: "queued" });
      db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(
        key,
        `${fingerprint}:${queued.id}`,
      );
      return queued;
    });
    onQueued();
    return { taskId: task.id };
  };
}
