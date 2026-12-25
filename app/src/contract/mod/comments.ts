import { diffCommentSchema } from "#api";
import { z } from "zod";

/** A comment waiting in a task's unsent reply. The mod that adds it picks the `id`. */
export const replyCommentSchema = diffCommentSchema.extend({ id: z.string().min(1).max(100) });
export type ReplyComment = z.infer<typeof replyCommentSchema>;

/** The host applies these to the task the mod's frame was opened for, never one the mod names. */
export const commentsRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), comment: replyCommentSchema }),
  z.object({ action: z.literal("update"), comment: replyCommentSchema }),
  z.object({ action: z.literal("remove"), id: z.string() }),
]);
export type CommentsRequest = z.infer<typeof commentsRequestSchema>;
