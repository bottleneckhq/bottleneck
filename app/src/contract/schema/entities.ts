import { z } from "zod";

import { taskPlacementSchema } from "./board.js";
import {
  agentProviderSchema,
  runExitReasonSchema,
  runOriginSchema,
  runStatusSchema,
  settingScopeSchema,
  taskNeedsInputReasonSchema,
  taskStatusSchema,
} from "./enums.js";
import { syncableObject, timestampSchema } from "./record.js";
import { uuidV7Schema } from "./uuid.js";

export const projectSchema = syncableObject({
  name: z.string().min(1),
  defaultBranch: z.string().min(1).nullable(),
});

export type Project = z.infer<typeof projectSchema>;

/**
 * The built-in General project, for tasks outside a repository. Every device
 * creates it with this fixed ID, so copies from different devices are one record.
 */
export const GENERAL_PROJECT_ID = "01a15bc1-f400-7529-9f16-c16b4dcfff07";

/** The maximum length of a tag accepted by the API. */
export const MAX_TAG_LENGTH = 50;

/** A titled collection of tasks in one project, with notes on the plan and goal in `body`. */
export const epicSchema = syncableObject({
  projectId: uuidV7Schema,
  title: z.string().min(1),
  body: z.string(),
  /** The local Git branch its tasks start from and merge into. Absent, they use their own. */
  branch: z.exactOptional(z.string().min(1)),
});

export type Epic = z.infer<typeof epicSchema>;

/** A finished response in another task or in the conversation with Bot. */
export const taskForkSchema = z.object({
  taskId: uuidV7Schema,
  /** The response's `run.exited` event. */
  eventId: uuidV7Schema,
});

export const taskSchema = syncableObject({
  projectId: uuidV7Schema,
  /** The epic this task belongs to. */
  epicId: z.exactOptional(uuidV7Schema),
  /**
   * Tasks to finish before this one. Empty means it was planned and needs none; absent means nobody
   * has said. It is advice: starting the task early is allowed.
   */
  dependsOn: z.exactOptional(z.array(uuidV7Schema)),
  /** The board column it was put in. Absent, it is in the layout's column for its status. */
  placement: z.exactOptional(taskPlacementSchema),
  /**
   * Present on the conversation with Bottleneck's own agent. It runs and takes replies like a
   * task, but `tasks.list` leaves it out, so it never appears on the board.
   */
  conversation: z.exactOptional(z.object({})),
  /** The response it was forked from. Its first turn starts with the conversation up to there. */
  forkedFrom: z.exactOptional(taskForkSchema),
  title: z.string().min(1),
  body: z.string(),
  status: taskStatusSchema,
  needsInputReason: taskNeedsInputReasonSchema.nullable(),
  /**
   * How the task asks to be run. Draft nulls inherit settings at first queue
   * entry; assigned model/effort nulls leave the choice to the CLI. Each run
   * records the values it actually used. `effortLevel` is a
   * provider-specific name such as `high`; the app checks it against the
   * provider's current options, so new levels are not a contract change.
   */
  provider: agentProviderSchema.nullable(),
  model: z.string().min(1).nullable(),
  effortLevel: z.string().min(1).nullable(),
  /** Short labels shown on the task's card, such as a ticket number. Older records have none. */
  tags: z.array(z.string().min(1)).default([]),
}).superRefine((task, ctx) => {
  if (task.status !== "needs_input" && task.needsInputReason !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["needsInputReason"],
      message: "needsInputReason must be null unless status is needs_input",
    });
  }
});

export type Task = z.infer<typeof taskSchema>;

/** Caps for one attempt. Null on a cap means that cap is not set. */
export const effortBudgetSchema = z.object({
  level: z.string().min(1).nullable(),
  maxTurns: z.number().int().positive().nullable(),
  maxCostUsd: z.number().nonnegative().nullable(),
  maxTokens: z.number().int().positive().nullable(),
});

export type EffortBudget = z.infer<typeof effortBudgetSchema>;

export const tokenUsageSchema = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

export type TokenUsage = z.infer<typeof tokenUsageSchema>;

export const runSchema = syncableObject({
  taskId: uuidV7Schema,
  provider: agentProviderSchema,
  model: z.string().min(1),
  effort: effortBudgetSchema,
  sessionId: z.string().min(1).nullable(),
  costUsd: z.number().nonnegative().nullable(),
  tokens: tokenUsageSchema.nullable(),
  timing: z.object({
    startedAt: timestampSchema.nullable(),
    finishedAt: timestampSchema.nullable(),
  }),
  status: runStatusSchema,
  exitReason: runExitReasonSchema.nullable(),
  /** Absent means `app`. The app shows external runs but never starts, stops, or counts them. */
  origin: z.exactOptional(runOriginSchema),
}).superRefine((run, ctx) => {
  if (run.status === "exited") {
    if (run.exitReason === null) {
      ctx.addIssue({
        code: "custom",
        path: ["exitReason"],
        message: "exitReason is required when status is exited",
      });
    }
    if (run.timing.startedAt === null) {
      ctx.addIssue({
        code: "custom",
        path: ["timing", "startedAt"],
        message: "startedAt is required when status is exited",
      });
    }
    if (run.timing.finishedAt === null) {
      ctx.addIssue({
        code: "custom",
        path: ["timing", "finishedAt"],
        message: "finishedAt is required when status is exited",
      });
    }
    if (
      run.timing.startedAt !== null &&
      run.timing.finishedAt !== null &&
      run.timing.finishedAt < run.timing.startedAt
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["timing", "finishedAt"],
        message: "finishedAt must be greater than or equal to startedAt",
      });
    }
    return;
  }

  if (run.exitReason !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["exitReason"],
      message: "exitReason must be null until the run has exited",
    });
  }
  if (run.timing.finishedAt !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["timing", "finishedAt"],
      message: "finishedAt must be null until the run has exited",
    });
  }
  if (run.status === "pending" && run.timing.startedAt !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["timing", "startedAt"],
      message: "startedAt must be null while the run is pending",
    });
  }
  if (run.status !== "pending" && run.timing.startedAt === null) {
    ctx.addIssue({
      code: "custom",
      path: ["timing", "startedAt"],
      message: "startedAt is required once the run has started",
    });
  }
});

export type Run = z.infer<typeof runSchema>;

export const eventSchema = syncableObject({
  taskId: uuidV7Schema,
  runId: uuidV7Schema.nullable(),
  /** Dotted name such as `task.status_changed`. Open so new kinds are not a break. */
  kind: z.string().min(1),
  message: z.string().nullable(),
  data: z.record(z.string(), z.json()),
});

export type Event = z.infer<typeof eventSchema>;

const artifactBase = {
  taskId: uuidV7Schema,
  runId: uuidV7Schema.nullable(),
};

/**
 * A file the user sent with a prompt. `eventId` is the reply it was sent with;
 * null means the task's original prompt. The bytes stay in the app's data folder
 * on the device that received them; only this metadata is a record.
 */
export const attachmentArtifactSchema = syncableObject({
  ...artifactBase,
  kind: z.literal("attachment"),
  eventId: uuidV7Schema.nullable(),
  filename: z.string().min(1),
  mediaType: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
});

export type AttachmentArtifact = z.infer<typeof attachmentArtifactSchema>;

export const artifactSchema = z.discriminatedUnion("kind", [
  syncableObject({
    ...artifactBase,
    kind: z.literal("branch"),
    branchName: z.string().min(1),
  }),
  syncableObject({
    ...artifactBase,
    kind: z.literal("worktree"),
    branchName: z.string().min(1),
    /** The branch the task started from and merges into. */
    baseBranch: z.string().min(1),
    /** The commit on `baseBranch` that holds the task's work; null until it merges. */
    mergedCommit: z.string().min(1).nullable(),
    /** The folder name of the extra directory it is for; absent for the project folder. */
    directory: z.exactOptional(z.string().min(1)),
  }),
  syncableObject({
    ...artifactBase,
    kind: z.literal("diff"),
    summary: z.string(),
  }),
  attachmentArtifactSchema,
]);

export type Artifact = z.infer<typeof artifactSchema>;

export const settingSchema = syncableObject({
  scope: settingScopeSchema,
  projectId: uuidV7Schema.nullable(),
  key: z.string().min(1),
  value: z.json(),
}).superRefine((setting, ctx) => {
  if (setting.scope === "project" && setting.projectId === null) {
    ctx.addIssue({
      code: "custom",
      path: ["projectId"],
      message: "projectId is required when scope is project",
    });
  }
  if (setting.scope === "app" && setting.projectId !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["projectId"],
      message: "projectId must be null when scope is app",
    });
  }
});

export type Setting = z.infer<typeof settingSchema>;
