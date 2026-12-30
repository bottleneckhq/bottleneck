import { z } from "zod";

import { taskNeedsInputReasonSchema, taskStatusSchema } from "./enums.js";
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

/** The workflow of projects that have no other. Its layout is the `board.layout` setting. */
export const DEFAULT_WORKFLOW_ID = "01a15bc1-f400-7000-8000-000000000010";
export const DEFAULT_WORKFLOW_NAME = "Default";

export const MAX_WORKFLOW_NAME_LENGTH = 30;
export const MAX_BOARD_COLUMNS = 12;
export const MAX_COLUMN_BUTTONS = 3;
export const MAX_COLUMN_RULES = 8;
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

/**
 * What a column checks when its agent finishes. `merge`: whether the task's worktrees have changes
 * to merge; a task without one never does. `folder`: whether the project folder has uncommitted
 * changes, whoever made them. Only tasks that work in that folder match it.
 */
export const finishConditionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("merge"), unmerged: z.boolean() }),
  z.object({ kind: z.literal("folder"), changed: z.boolean() }),
]);

export type FinishCondition = z.infer<typeof finishConditionSchema>;

/** What a column checks when its agent needs input. A failed turn counts as a `question`. */
export const needsInputConditionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reason"), reason: taskNeedsInputReasonSchema }),
]);

export type NeedsInputCondition = z.infer<typeof needsInputConditionSchema>;

/** Sends a card to `to` when it matches. The first matching rule wins. */
export const finishRuleSchema = z.object({ when: finishConditionSchema, to: uuidV7Schema });
export const needsInputRuleSchema = z.object({ when: needsInputConditionSchema, to: uuidV7Schema });

export type FinishRule = z.infer<typeof finishRuleSchema>;
export type NeedsInputRule = z.infer<typeof needsInputRuleSchema>;

export const boardColumnSchema = z.looseObject({
  id: uuidV7Schema,
  name: z.string().trim().min(1).max(MAX_COLUMN_NAME_LENGTH),
  /** Uses this status's theme color. It doesn't tie the column to the status. */
  tone: taskStatusSchema,
  /**
   * A `hidden` column still shows a narrow strip with a count, even without cards, so cards can
   * be dropped on it. A `collapsedWhenEmpty` column is that strip only until it has cards. A
   * `never` column shows nothing, even with cards.
   */
  show: z.enum(["always", "withCards", "hidden", "collapsedWhenEmpty", "never"]),
  /** Shown below a neighboring column instead of beside it: the previous one, unless `stackUnder`. */
  stacked: z.boolean(),
  /** Stacks below the next column instead. It counts only while `stacked` is true. */
  stackUnder: z.exactOptional(z.literal("next")),
  arrival: columnArrivalSchema,
  /** Checked in order when an agent finishes here, before `whenFinished`. */
  finishRules: z.exactOptional(z.array(finishRuleSchema).max(MAX_COLUMN_RULES)),
  /**
   * Where a card here goes when its agent finishes and no rule matches; null follows
   * `landing.pending_approval`.
   */
  whenFinished: uuidV7Schema.nullable(),
  /**
   * Checked in order when a card needs input, before `landing.needs_input`. Only the rules of the
   * `landing.working` column apply: other columns that run agents keep their cards.
   */
  needsInputRules: z.exactOptional(z.array(needsInputRuleSchema).max(MAX_COLUMN_RULES)),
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

export const workflowNameSchema = z.string().trim().min(1).max(MAX_WORKFLOW_NAME_LENGTH);

/**
 * The workflow that each project or group of projects uses, by ID. A project's own choice comes
 * before its group's.
 */
export const workflowAssignmentsSchema = z.object({
  groups: z.record(uuidV7Schema, uuidV7Schema),
  projects: z.record(uuidV7Schema, uuidV7Schema),
});

export type WorkflowAssignments = z.infer<typeof workflowAssignmentsSchema>;

/**
 * Where a card was put. It counts only while the task still has `status`, so a program that
 * changes a status without knowing about columns can't leave the card behind.
 */
export const taskPlacementSchema = z.object({
  columnId: uuidV7Schema,
  status: taskStatusSchema,
});

export type TaskPlacement = z.infer<typeof taskPlacementSchema>;
