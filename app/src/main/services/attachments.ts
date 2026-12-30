import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { attachmentArtifactSchema, uuidv7, type AttachmentArtifact } from "#schema";

import { composerDraftKey, readUploads, replyDraftKeyPrefix } from "../../shared/prompt-drafts.js";
import type { Database } from "../db/connection.js";
import { ApiError } from "../ipc/router.js";
import { taskArchived } from "../repositories/task-archive.js";

export type ImageMediaType = "image/png" | "image/jpeg";

/** Decodes an image and re-encodes it within the size agents accept. */
export type PrepareImage = (
  data: Buffer,
  mediaType: ImageMediaType,
) => { data: Buffer; mediaType: ImageMediaType };

/** An image file an agent receives with its prompt. */
export interface PromptImage {
  path: string;
  mediaType: ImageMediaType;
}

const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const extensions: Record<ImageMediaType, string> = { "image/png": "png", "image/jpeg": "jpg" };
const mediaTypes = Object.keys(extensions) as ImageMediaType[];
/** Grace period for unused uploads and images on deleted tasks. */
const UNUSED_IMAGE_MS = 7 * 24 * 60 * 60 * 1000;

function fromRow(row: Record<string, unknown>): AttachmentArtifact {
  return attachmentArtifactSchema.parse({
    ...(JSON.parse(String(row["extra"])) as object),
    ...(JSON.parse(String(row["data"])) as object),
    id: row["id"],
    taskId: row["task_id"],
    runId: row["run_id"],
    kind: row["kind"],
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
    deletedAt: row["deleted_at"],
    deviceId: row["device_id"],
  });
}

/**
 * Image files live in `<data folder>/attachments/<id>.<ext>`. An upload becomes an
 * attachment artifact when it is sent with a task or reply; until then it is unsent.
 */
export function createAttachmentsService(
  db: Database,
  deviceId: string,
  root: string,
  prepare: PrepareImage,
  now = Date.now,
) {
  const path = (id: string, mediaType: ImageMediaType) =>
    join(root, `${id}.${extensions[mediaType]}`);

  function find(id: string): PromptImage | null {
    for (const mediaType of mediaTypes) {
      const file = path(id, mediaType);
      if (existsSync(file)) return { path: file, mediaType };
    }
    return null;
  }

  function sent(id: string): AttachmentArtifact | null {
    const row = db
      .prepare(
        "SELECT * FROM artifacts WHERE id = ? AND kind = 'attachment' AND deleted_at IS NULL",
      )
      .get(id);
    return row ? fromRow(row) : null;
  }

  return {
    create({ filename, dataUrl }: { filename: string; dataUrl: string }) {
      const match = /^data:(image\/(?:png|jpeg));base64,([a-z0-9+/=]+)$/i.exec(dataUrl);
      if (!match) throw new ApiError("invalid_input", "Only PNG and JPEG images are supported.");
      const source = Buffer.from(match[2]!, "base64");
      if (source.length === 0) throw new ApiError("invalid_input", "The image is empty.");
      if (source.length > MAX_SOURCE_BYTES)
        throw new ApiError("invalid_input", "Images must be 20 MB or smaller.");
      let image;
      try {
        image = prepare(source, match[1]!.toLowerCase() as ImageMediaType);
      } catch {
        throw new ApiError("invalid_input", "The image could not be read.");
      }
      const id = uuidv7();
      mkdirSync(root, { recursive: true });
      writeFileSync(path(id, image.mediaType), image.data, { flag: "wx" });
      return { id, filename, mediaType: image.mediaType, byteSize: image.data.length };
    },
    read(id: string): string {
      const image = find(id);
      if (!image) throw new ApiError("not_found", "Image not found on this device.");
      return `data:${image.mediaType};base64,${readFileSync(image.path).toString("base64")}`;
    },
    list(taskId: string): AttachmentArtifact[] {
      return db
        .prepare(
          "SELECT * FROM artifacts WHERE task_id = ? AND kind = 'attachment' AND deleted_at IS NULL ORDER BY id",
        )
        .all(taskId)
        .map(fromRow);
    },
    /** Records uploads sent with a prompt. Run inside the transaction that saves the prompt. */
    send(
      taskId: string,
      eventId: string | null,
      uploads: { id: string; filename: string }[],
      timestamp: number,
    ) {
      const insert = db.prepare(
        "INSERT INTO artifacts (id, task_id, run_id, kind, data, created_at, updated_at, deleted_at, device_id) VALUES (?, ?, NULL, 'attachment', ?, ?, ?, NULL, ?)",
      );
      const log = db.prepare(
        "INSERT INTO change_log (entity, entity_id, changed_at) VALUES ('artifact', ?, ?)",
      );
      for (const upload of uploads) {
        const image = find(upload.id);
        if (!image)
          throw new ApiError(
            "invalid_input",
            `${upload.filename} is no longer available. Remove it and attach it again.`,
          );
        if (db.prepare("SELECT 1 FROM artifacts WHERE id = ?").get(upload.id))
          throw new ApiError("invalid_input", `${upload.filename} was already sent.`);
        const attachment = attachmentArtifactSchema.parse({
          id: upload.id,
          taskId,
          runId: null,
          kind: "attachment",
          eventId,
          filename: upload.filename,
          mediaType: image.mediaType,
          byteSize: statSync(image.path).size,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
          deviceId,
        });
        const { eventId: owner, filename, mediaType, byteSize } = attachment;
        insert.run(
          attachment.id,
          taskId,
          JSON.stringify({ eventId: owner, filename, mediaType, byteSize }),
          timestamp,
          timestamp,
          deviceId,
        );
        log.run(attachment.id, timestamp);
      }
    },
    /** Leaves out attachments whose file is gone. */
    available: (ids: string[]) => ids.filter((id) => sent(id) && find(id)),
    /** Files for sent attachments, in order. A missing file fails the turn rather than dropping it. */
    images(ids: string[]): PromptImage[] {
      return ids.map((id) => {
        const attachment = sent(id);
        const image = attachment && find(id);
        if (!image)
          throw new Error(
            `The attached image ${attachment?.filename ?? id} is not available on this device.`,
          );
        return image;
      });
    },
    /**
     * Deletes old unreferenced uploads and images whose task was deleted over a week ago.
     * Saved drafts keep their uploads. Artifact records stay with the deleted task.
     */
    prune() {
      if (!existsSync(root)) return;
      const cutoff = now() - UNUSED_IMAGE_MS;
      const drafts = db
        .prepare(
          `SELECT settings.value FROM settings
           LEFT JOIN tasks ON tasks.id = substr(settings.key, ?)
           WHERE settings.scope = 'app' AND settings.project_id IS NULL
             AND settings.deleted_at IS NULL AND json_valid(settings.value)
             AND (settings.key = ? OR (
               settings.key GLOB ? AND tasks.id IS NOT NULL
               AND (tasks.deleted_at IS NULL OR tasks.deleted_at >= ? OR ${taskArchived("tasks.id")})
             ))`,
        )
        .iterate(
          replyDraftKeyPrefix.length + 1,
          composerDraftKey,
          `${replyDraftKeyPrefix}*`,
          cutoff,
        );
      const draftUploads = new Set<string>();
      for (const { value } of drafts) {
        const draft = JSON.parse(String(value)) as { attachments?: unknown } | null;
        for (const { id } of readUploads(draft?.attachments)) draftUploads.add(id);
      }
      const owner = db.prepare(
        `SELECT CASE WHEN ${taskArchived("tasks.id")} THEN NULL ELSE tasks.deleted_at END AS deleted_at
         FROM artifacts JOIN tasks ON tasks.id = artifacts.task_id WHERE artifacts.id = ?`,
      );
      for (const name of readdirSync(root)) {
        const id = name.replace(/\.[^.]+$/, "");
        const file = join(root, name);
        const task = owner.get(id);
        if (!task && draftUploads.has(id)) continue;
        const unusedSince = task ? task["deleted_at"] : statSync(file).mtimeMs;
        if (unusedSince === null || Number(unusedSince) >= cutoff) continue;
        rmSync(file, { force: true });
      }
    },
  };
}

export type AttachmentsService = ReturnType<typeof createAttachmentsService>;
