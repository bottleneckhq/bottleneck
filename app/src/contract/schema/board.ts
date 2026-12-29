import { z } from "zod";

import { taskStatusSchema } from "./enums.js";
import { uuidV7Schema } from "./uuid.js";

/**
 * Board columns are where the user keeps a card. They are separate from the task's status, which
 * is what its agent is doing.
 */

/** The columns every board starts with. Their IDs are fixed, so every device means the same ones. */
export const BOARD_COLUMN_IDS = {
  drafts: "01a15bc1-f400-7000-8000-000000000001",
  working: "01a15bc1-f400-7000-8000-000000000002",
  queued: "01a15bc1-f400-7000-8000-000000000003",
  needsInput: "01a15bc1-f400-7000-8000-000000000004",
  review: "01a15bc1-f400-7000-8000-000000000005",
  done: "01a15bc1-f400-7000-8000-000000000006",
} as const;

export const MAX_BOARD_COLUMNS = 12;
export const MAX_COLUMN_BUTTONS = 3;
export const MAX_COLUMN_NAME_LENGTH = 30;
export const MAX_COLUMN_INSTRUCTIONS_LENGTH = 4_000;

/**
 * What happens to a card when the user moves it into a column, or its agent finishes and it moves
 * there. `run` starts the agent; `instructions` are sent to a task that has already run. `finish`
 * marks the task done without merging it. `stop` stops the agent and returns the task to a draft.
 */
export const columnArrivalSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("none") }),
  z.object({
    action: z.literal("run"),
    instructions: z.string().max(MAX_COLUMN_INSTRUCTIONS_LENGTH),
  }),
  z.object({ action: z.literal("finish") }),
  z.object({ action: z.literal("stop") }),
]);

export type ColumnArrival = z.infer<typeof columnArrivalSchema>;

/**
 * What a button in task detail does. `merge` merges the task's worktree. The rest are what a column
 * can do when a card arrives.
 */
export const buttonActionSchema = z.enum(["merge", "finish", "run", "none", "stop"]);

export type ButtonAction = z.infer<typeof buttonActionSchema>;

/** A button in task detail. It does its own action, whatever `to` does when a card arrives. */
export const columnButtonSchema = z.object({
  /** Null names the button after what it does, such as Queue, Merge, or Done. */
  label: z.string().trim().min(1).max(20).nullable(),
  action: buttonActionSchema,
  /**
   * Where the card goes. A merge moves it only once its changes land, and can name the button's own
   * column to leave it there.
   */
  to: uuidV7Schema,
  /** The column's main button, highlighted and pressed with ⌘⇧↵. Without one, it is the first. */
  main: z.exactOptional(z.boolean()),
});

export type ColumnButton = z.infer<typeof columnButtonSchema>;

export const boardColumnSchema = z.looseObject({
  id: uuidV7Schema,
  name: z.string().trim().min(1).max(MAX_COLUMN_NAME_LENGTH),
  /** Uses this status's theme color. It doesn't tie the column to the status. */
  tone: taskStatusSchema,
  /**
   * A `hidden` column still shows a narrow strip with a count while it has cards. A `never`
   * column shows nothing, even with cards.
   */
  show: z.enum(["always", "withCards", "hidden", "never"]),
  /** Shown below the previous column instead of beside it. */
  stacked: z.boolean(),
  arrival: columnArrivalSchema,
  /** Where a card here goes when its agent finishes; null follows `landing.pending_approval`. */
  whenFinished: uuidV7Schema.nullable(),
  /** Shown at the bottom of task detail while the card is here. */
  buttons: z.array(columnButtonSchema).max(MAX_COLUMN_BUTTONS),
});

export type BoardColumn = z.infer<typeof boardColumnSchema>;

export const boardLayoutSchema = z.looseObject({
  /** Left to right. */
  columns: z.array(boardColumnSchema).min(1).max(MAX_BOARD_COLUMNS),
  /** Where a card goes when its task enters each status, unless its column says otherwise. */
  landing: z.object({
    draft: uuidV7Schema,
    queued: uuidV7Schema,
    working: uuidV7Schema,
    needs_input: uuidV7Schema,
    pending_approval: uuidV7Schema,
    done: uuidV7Schema,
  }),
});

export type BoardLayout = z.infer<typeof boardLayoutSchema>;

/**
 * Where a card was put. It counts only while the task still has `status`, so a program that
 * changes a status without knowing about columns can't leave the card behind.
 */
export const taskPlacementSchema = z.object({
  columnId: uuidV7Schema,
  status: taskStatusSchema,
});

export type TaskPlacement = z.infer<typeof taskPlacementSchema>;
