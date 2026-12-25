import type { Operations } from "#api";
import type { z } from "zod";

export const composerDraftKey = "ui.taskComposer";
export const replyDraftKeyPrefix = "ui.taskReply.";

/** An image saved by the app and ready to send with a prompt. */
export type Upload = z.output<Operations["attachments.create"]["output"]>["attachment"];

export function readUploads(value: unknown): Upload[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Upload =>
      item !== null &&
      typeof item === "object" &&
      typeof item.id === "string" &&
      typeof item.filename === "string" &&
      typeof item.mediaType === "string" &&
      typeof item.byteSize === "number",
  );
}
