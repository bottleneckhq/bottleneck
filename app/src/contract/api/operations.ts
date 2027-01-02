import {
  MAX_TAG_LENGTH,
  agentProviderSchema,
  attachmentArtifactSchema,
  boardLayoutSchema,
  buttonActionSchema,
  epicSchema,
  eventSchema,
  projectSchema,
  runSchema,
  settingSchema,
  settingScopeSchema,
  taskForkSchema,
  taskNeedsInputReasonSchema,
  taskSchema,
  taskStatusSchema,
  uuidV7Schema,
  workflowAssignmentsSchema,
  workflowNameSchema,
} from "#schema";
import { z } from "zod";

import { citationSchema, MAX_CITATIONS } from "./citations.js";
import { diffCommentSchema, MAX_COMMENTS } from "./comments.js";
import { API_VERSION } from "./version.js";
import { executionStateSchema, questionAnswersSchema } from "./execution.js";
import {
  projectDiffFileSchema,
  projectDirectoriesSchema,
  projectDiffOptionsSchema,
  projectDiffSchema,
  taskBranchConflictsSchema,
  taskBranchesSchema,
  taskChangesSchema,
  diffComparisonSchema,
  directorySchema,
  taskDiffFileSchema,
  taskDiffOptionsSchema,
  taskDiffSchema,
  workspaceStateSchema,
} from "./workspace.js";

const idInput = z.object({
  id: uuidV7Schema,
});

/** A task or project, and one of its extra directories; without it, the project folder. */
const directoryInput = idInput.extend({ directory: z.exactOptional(directorySchema) });

/** Leave a field out, or send null, to use the default from settings. */
const runPreferenceInput = {
  provider: z.exactOptional(agentProviderSchema.nullable()),
  model: z.exactOptional(z.string().min(1).nullable()),
  effortLevel: z.exactOptional(z.string().min(1).nullable()),
};

/**
 * How a started task's context reaches its next model or agent. `full` resumes a session, `summary`
 * has the previous agent write a handoff note first, and `new` sends recent messages.
 */
export const switchContextSchema = z.enum(["full", "summary", "new"]);
export type SwitchContext = z.infer<typeof switchContextSchema>;

/** Replaces the whole list. The app drops repeats that differ only by case. */
const tagsInput = z.exactOptional(z.array(z.string().trim().min(1).max(MAX_TAG_LENGTH)));

/** An image saved by `attachments.create` that has not been sent yet. */
const uploadSchema = z.object({
  id: uuidV7Schema,
  filename: z.string().min(1).max(255),
  mediaType: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
});

export const MAX_ATTACHMENTS = 10;
/** The most tasks that one task can depend on. */
export const MAX_PREREQUISITES = 20;
/** Uploads to send with a prompt. Each upload can be sent once. */
const attachmentsInput = z.exactOptional(
  z
    .array(z.object({ id: uuidV7Schema, filename: z.string().min(1).max(255) }))
    .max(MAX_ATTACHMENTS),
);

const settingIdentity = {
  scope: settingScopeSchema,
  projectId: uuidV7Schema.nullable(),
  key: z.string().min(1),
};

function checkSettingScope(
  value: { scope: "app" | "project"; projectId: string | null },
  ctx: z.RefinementCtx,
) {
  if ((value.scope === "app") !== (value.projectId === null)) {
    ctx.addIssue({
      code: "custom",
      path: ["projectId"],
      message: "App settings require null projectId; project settings require a projectId",
    });
  }
}

const savedLayout = {
  layout: boardLayoutSchema,
  /** The layout before the last save, for undoing it; null before the first save. */
  previous: boardLayoutSchema.nullable(),
  /** Why the saved layout can't be used, in which case `layout` is the standard one. */
  problem: z.string().nullable(),
};

const boardStateSchema = z.object({
  /** The Default workflow, which projects use unless they or their group have another. */
  ...savedLayout,
  /** The other workflows, oldest first. Columns with the same ID are one column on the board. */
  workflows: z.array(z.object({ id: uuidV7Schema, name: workflowNameSchema, ...savedLayout })),
  /** What the user chose. A choice can be the Default workflow. */
  assignments: workflowAssignmentsSchema,
  /** The workflow each project uses once its group is considered. The rest use Default. */
  projectWorkflows: z.record(uuidV7Schema, uuidV7Schema),
});

const usageWindow = z.object({
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.number().int().nonnegative(),
});

/** Tokens a turn processed. Each token is counted in exactly one field. */
const usageTokens = z.object({
  /** Input the provider had not cached. */
  input: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative(),
  cacheWrite: z.number().int().nonnegative(),
  /** Includes reasoning. */
  output: z.number().int().nonnegative(),
});

export const usageRanges = ["24h", "7d", "30d", "90d", "1y"] as const;

export const operations = {
  "attachments.create": operation(
    "attachments.create",
    // A PNG or JPEG data URL; images are resized to the size agents accept.
    z.object({ filename: z.string().min(1).max(255), dataUrl: z.string().min(1).max(28_000_000) }),
    z.object({ attachment: uploadSchema }),
  ),
  "attachments.read": operation(
    "attachments.read",
    idInput,
    z.object({ dataUrl: z.string().min(1) }),
  ),
  "attachments.list": operation(
    "attachments.list",
    z.object({ taskId: uuidV7Schema }),
    z.object({ attachments: z.array(attachmentArtifactSchema) }),
  ),
  "tasks.execution": operation("tasks.execution", idInput, executionStateSchema),
  "tasks.setPermissionMode": operation(
    "tasks.setPermissionMode",
    z.object({ id: uuidV7Schema, mode: z.string().min(1).max(100) }),
    executionStateSchema,
  ),
  "tasks.resolveApproval": operation(
    "tasks.resolveApproval",
    z.object({
      id: uuidV7Schema,
      requestId: uuidV7Schema,
      decision: z.enum(["allow", "deny"]),
      note: z.exactOptional(z.string().max(2000)),
    }),
    executionStateSchema,
  ),
  "tasks.answerQuestion": operation(
    "tasks.answerQuestion",
    z.object({ id: uuidV7Schema, requestId: uuidV7Schema, answers: questionAnswersSchema }),
    executionStateSchema,
  ),
  "tasks.workspace": operation("tasks.workspace", idInput, workspaceStateSchema),
  // Runs Git diffs, so read it for an open task rather than a whole board.
  "tasks.changes": operation("tasks.changes", idInput, taskChangesSchema),
  "tasks.diff": operation(
    "tasks.diff",
    directoryInput.extend({ compare: z.exactOptional(diffComparisonSchema) }),
    taskDiffSchema,
  ),
  "tasks.diffFile": operation(
    "tasks.diffFile",
    directoryInput.extend({
      path: z.string().min(1),
      compare: z.exactOptional(diffComparisonSchema),
    }),
    taskDiffFileSchema,
  ),
  "tasks.diffOptions": operation("tasks.diffOptions", directoryInput, taskDiffOptionsSchema),
  "tasks.branches": operation("tasks.branches", directoryInput, taskBranchesSchema),
  // Tests whether `tasks.setBranch` can move a worktree task's own changes onto a branch.
  "tasks.branchConflicts": operation(
    "tasks.branchConflicts",
    directoryInput.extend({ branch: z.string().min(1) }),
    taskBranchConflictsSchema,
  ),
  // With a worktree, changes the branch it merges into, moving only the task's own changes when
  // the branch lacks commits from the old one. Conflicts there reject the call unless
  // `resolveConflicts`, which leaves them for the task's agent in a new turn. Otherwise, switches
  // the project folder.
  "tasks.setBranch": operation(
    "tasks.setBranch",
    directoryInput.extend({
      branch: z.string().min(1),
      resolveConflicts: z.exactOptional(z.boolean()),
    }),
    taskChangesSchema,
  ),
  // Merges every directory. Returns once the merge starts; read its progress with `tasks.workspace`.
  "tasks.merge": operation("tasks.merge", idInput, workspaceStateSchema),
  // Answers a failed check: `fix` sends its output to the task's agent, starting a turn.
  "tasks.resolveCheck": operation(
    "tasks.resolveCheck",
    z.object({ id: uuidV7Schema, action: z.enum(["fix", "dismiss"]) }),
    workspaceStateSchema,
  ),
  "agents.usage": operation(
    "agents.usage",
    z.object({ provider: agentProviderSchema }),
    z.object({
      provider: agentProviderSchema,
      checkedAt: z.number().int().nonnegative(),
      observedAt: z.number().int().nonnegative().nullable(),
      primary: usageWindow.nullable(),
      weekly: usageWindow.nullable(),
      detail: z.string(),
    }),
  ),
  // Totals from the session logs agents keep on this device, including sessions started
  // outside Bottleneck. Totals are saved, so they stay after an agent deletes its logs. Costs are estimates at public API prices, in US dollars.
  "usage.report": operation(
    "usage.report",
    z.object({ range: z.enum(usageRanges) }),
    z.object({
      range: z.enum(usageRanges),
      checkedAt: z.number().int().nonnegative(),
      /** When each period starts, oldest first: hours for `24h`, else days in local time. */
      periods: z.array(z.number().int().nonnegative()),
      sessions: z.array(
        z.object({ provider: agentProviderSchema, count: z.number().int().positive() }),
      ),
      usage: z.array(
        z.object({
          /** One of `periods`. */
          period: z.number().int().nonnegative(),
          provider: agentProviderSchema,
          model: z.string().min(1),
          /** The listed task a run of this session belongs to, or null when there is none. */
          taskId: uuidV7Schema.nullable(),
          tokens: usageTokens,
          /** Null when the model has no known price. */
          cost: z
            .object({
              input: z.number().nonnegative(),
              cacheRead: z.number().nonnegative(),
              cacheWrite: z.number().nonnegative(),
              output: z.number().nonnegative(),
              /** What the cached input would have cost uncached, less what it did cost. */
              cacheSavings: z.number().nonnegative(),
            })
            .nullable(),
        }),
      ),
      /** Agents whose logs exist but could not be read, so their usage is missing. */
      unreadable: z.array(agentProviderSchema),
      prices: z.object({
        source: z.enum(["models.dev", "bundled"]),
        updatedAt: z.number().int().nonnegative(),
      }),
    }),
  ),
  /** This computer's performance now. A metric it can't report is null. */
  "system.metrics": operation(
    "system.metrics",
    z.object({}),
    z.object({
      checkedAt: z.number().int().nonnegative(),
      uptimeSeconds: z.number().nonnegative(),
      cpu: z.object({
        model: z.string(),
        usagePercent: z.number().min(0).max(100),
        /** Each core's use. */
        cores: z.array(z.number().min(0).max(100)),
        /** Over 1, 5, and 15 minutes. */
        loadAverage: z.array(z.number().nonnegative()).length(3),
      }),
      memory: z.object({
        totalBytes: z.number().nonnegative(),
        usedBytes: z.number().nonnegative(),
        compressedBytes: z.number().nonnegative().nullable(),
        swapUsedBytes: z.number().nonnegative().nullable(),
        pressure: z.enum(["normal", "warning", "critical"]).nullable(),
      }),
      gpu: z.object({ usagePercent: z.number().min(0).max(100) }).nullable(),
      network: z
        .object({
          receivedPerSecond: z.number().nonnegative(),
          sentPerSecond: z.number().nonnegative(),
        })
        .nullable(),
      /** The volume with the user's home folder. */
      disk: z
        .object({ totalBytes: z.number().nonnegative(), freeBytes: z.number().nonnegative() })
        .nullable(),
      battery: z.object({ percent: z.number().min(0).max(100), charging: z.boolean() }).nullable(),
      processes: z
        .array(
          z.object({
            pid: z.number().int().nonnegative(),
            parentPid: z.number().int().nonnegative(),
            /** Only the program's name. Paths and arguments can hold private information. */
            name: z.string().min(1),
            /** The app it belongs to or was started from. */
            app: z.string().min(1).nullable(),
            /** 100 is one full core. Null until there is an earlier reading to compare with. */
            cpuPercent: z.number().nonnegative().nullable(),
            memoryBytes: z.number().nonnegative(),
            /** The task whose agent started it. */
            taskId: uuidV7Schema.nullable(),
          }),
        )
        .nullable(),
    }),
  ),
  "agents.catalog": operation(
    "agents.catalog",
    z.object({ provider: agentProviderSchema }),
    z.object({
      provider: agentProviderSchema,
      models: z.array(
        z.object({
          id: z.string().min(1),
          label: z.string().min(1),
          isDefault: z.boolean(),
          supportedEfforts: z.array(z.string().min(1)),
          defaultEffort: z.string().nullable(),
        }),
      ),
    }),
  ),
  "meta.versions": operation(
    "meta.versions",
    z.object({}),
    z.object({
      apiVersion: z.literal(API_VERSION),
      minSupportedVersion: z.string().min(1),
      latestVersion: z.string().min(1),
    }),
  ),
  "projects.list": operation(
    "projects.list",
    z.object({}),
    z.object({
      projects: z.array(projectSchema),
    }),
  ),
  "projects.get": operation(
    "projects.get",
    idInput,
    z.object({
      project: projectSchema,
    }),
  ),
  "projects.create": operation(
    "projects.create",
    z.object({
      name: z.string().min(1),
      repoPath: z.string().min(1),
      defaultBranch: z.exactOptional(z.string().min(1).nullable()),
      extraDirectoryPaths: z.exactOptional(z.array(z.string().min(1))),
    }),
    z.object({ project: projectSchema }),
  ),
  "projects.update": operation(
    "projects.update",
    z.object({
      id: uuidV7Schema,
      name: z.exactOptional(z.string().min(1)),
      repoPath: z.exactOptional(z.string().min(1)),
      defaultBranch: z.exactOptional(z.string().min(1).nullable()),
      extraDirectoryPaths: z.exactOptional(z.array(z.string().min(1))),
    }),
    z.object({ project: projectSchema }),
  ),
  "projects.directories": operation("projects.directories", idInput, projectDirectoriesSchema),
  // Like `tasks.diff*`, without a task. Uncommitted changes by default. `directory` is a name from
  // `projects.directories`; without it, they use the project folder.
  "projects.diff": operation(
    "projects.diff",
    directoryInput.extend({ compare: z.exactOptional(diffComparisonSchema) }),
    projectDiffSchema,
  ),
  "projects.diffFile": operation(
    "projects.diffFile",
    directoryInput.extend({
      path: z.string().min(1),
      compare: z.exactOptional(diffComparisonSchema),
    }),
    projectDiffFileSchema,
  ),
  "projects.diffOptions": operation(
    "projects.diffOptions",
    directoryInput,
    projectDiffOptionsSchema,
  ),
  "epics.list": operation(
    "epics.list",
    z.object({ projectId: z.exactOptional(uuidV7Schema) }),
    z.object({ epics: z.array(epicSchema) }),
  ),
  "epics.create": operation(
    "epics.create",
    z.object({
      projectId: uuidV7Schema,
      title: z.string().trim().min(1).max(200),
      body: z.string().max(12000),
    }),
    z.object({ epic: epicSchema }),
  ),
  "epics.update": operation(
    "epics.update",
    idInput.extend({ title: z.string().trim().min(1).max(200), body: z.string().max(12000) }),
    z.object({ epic: epicSchema }),
  ),
  "epics.addTask": operation(
    "epics.addTask",
    idInput.extend({ title: z.string().trim().min(1).max(200), body: z.string().max(12000) }),
    z.object({ task: taskSchema }),
  ),
  "epics.setTask": operation(
    "epics.setTask",
    z.object({ taskId: uuidV7Schema, epicId: uuidV7Schema.nullable() }),
    z.object({ task: taskSchema }),
  ),
  /** The conversation with Bottleneck's own agent, or null before its first message. */
  "conversations.current": operation(
    "conversations.current",
    z.object({}),
    z.object({ task: taskSchema.nullable() }),
  ),
  /**
   * Continues the conversation, or starts it. Agent choices apply only when starting it.
   * `context` "new" starts a new provider session with the recent messages, and "full" resumes the
   * current one. By default, a session left idle until its prompt cache expired is replaced.
   */
  "conversations.send": operation(
    "conversations.send",
    z
      .object({
        message: z.string().trim(),
        ...runPreferenceInput,
        attachments: attachmentsInput,
        context: z.exactOptional(z.enum(["new", "full"])),
        /** Passages of earlier responses that the message is about. */
        citations: z.exactOptional(z.array(citationSchema).max(MAX_CITATIONS)),
      })
      .refine(
        ({ message, attachments, citations }) =>
          message !== "" || Boolean(attachments?.length) || Boolean(citations?.length),
        { path: ["message"], message: "Enter a message, attach an image, or cite a response" },
      ),
    z.object({ task: taskSchema }),
  ),
  /** Every workflow's columns and rules, and which projects use them. */
  "board.get": operation("board.get", z.object({}), boardStateSchema),
  /**
   * Replaces a workflow's columns and rules. Rejects a layout that would strand cards or run agents
   * in a loop. Cards stay in their columns and no agent starts. A column's name, tone, and `show`
   * change in every workflow that has it. Mods cannot call it.
   */
  "board.save": operation(
    "board.save",
    z.object({
      layout: boardLayoutSchema,
      /** Where the cards of each removed column go. Required when it has cards. */
      moves: z.array(z.object({ from: uuidV7Schema, to: uuidV7Schema })),
      /** Leave out for the Default workflow. A new ID adds a workflow. */
      workflow: z.exactOptional(z.object({ id: uuidV7Schema, name: workflowNameSchema })),
    }),
    boardStateSchema,
  ),
  /**
   * Chooses a project's or group's workflow; null goes back to the project's group, or to Default.
   * No agent starts or stops. A card whose column the workflow lacks shows in the column for its
   * status. Mods cannot call it.
   */
  "board.assign": operation(
    "board.assign",
    z.object({
      target: z.object({ kind: z.enum(["project", "group"]), id: uuidV7Schema }),
      workflowId: uuidV7Schema.nullable(),
    }),
    boardStateSchema,
  ),
  /** Deletes a workflow other than Default, and every choice of it. Mods cannot call it. */
  "board.deleteWorkflow": operation("board.deleteWorkflow", idInput, boardStateSchema),
  /** Lists tasks, without the agent conversation. */
  "tasks.list": operation(
    "tasks.list",
    z.object({
      projectId: z.exactOptional(uuidV7Schema),
      status: z.exactOptional(taskStatusSchema),
    }),
    z.object({
      tasks: z.array(taskSchema),
    }),
  ),
  "tasks.get": operation(
    "tasks.get",
    idInput,
    z.object({
      task: taskSchema,
    }),
  ),
  "tasks.create": operation(
    "tasks.create",
    z.object({
      projectId: uuidV7Schema,
      title: z.string().min(1),
      body: z.string(),
      ...runPreferenceInput,
      tags: tagsInput,
      attachments: attachmentsInput,
      /**
       * Continues another task's conversation from a completed response, in a copy of its session
       * when the agent allows. `body` is the next message, and may be empty.
       */
      forkedFrom: z.exactOptional(taskForkSchema),
    }),
    z.object({
      task: taskSchema,
    }),
  ),
  "tasks.update": operation(
    "tasks.update",
    z.object({
      id: uuidV7Schema,
      projectId: z.exactOptional(uuidV7Schema),
      title: z.exactOptional(z.string().min(1)),
      body: z.exactOptional(z.string()),
      status: z.exactOptional(taskStatusSchema),
      needsInputReason: z.exactOptional(taskNeedsInputReasonSchema.nullable()),
      ...runPreferenceInput,
      /**
       * For a new model or agent on a started task. Without it, a new model resumes the session and
       * a new agent gets recent messages. `summary` spends the previous agent's tokens.
       */
      context: z.exactOptional(switchContextSchema),
      /** Stops the current turn so a new model, agent, or effort can continue the task now. */
      interrupt: z.exactOptional(z.boolean()),
      tags: tagsInput,
      /** Replaces the whole list. New entries must be in the task's project and can't form a loop. */
      dependsOn: z.exactOptional(z.array(uuidV7Schema).max(MAX_PREREQUISITES)),
      // Appends images to the original prompt of a draft that has never started.
      attachments: attachmentsInput,
    }),
    z.object({
      task: taskSchema,
    }),
  ),
  // Moves a card to a board column and does what the column does when a card arrives, or `action`
  // instead. With `merge`, the card stays where it is until its changes land; `workspace` is that
  // merge's state. It can name the card's own column. Otherwise `workspace` is null.
  "tasks.move": operation(
    "tasks.move",
    z.object({
      id: uuidV7Schema,
      columnId: uuidV7Schema,
      action: z.exactOptional(buttonActionSchema),
      /** Required to finish a task that has unmerged work, which is deleted. */
      discardUnmerged: z.exactOptional(z.boolean()),
    }),
    z.object({ task: taskSchema, workspace: workspaceStateSchema.nullable() }),
  ),
  "tasks.delete": operation(
    "tasks.delete",
    idInput,
    z.object({
      task: taskSchema,
    }),
  ),
  "tasks.respond": operation(
    "tasks.respond",
    z
      .object({
        id: uuidV7Schema,
        message: z.string().trim(),
        attachments: attachmentsInput,
        /** Comments on lines of the task's diff, in the order the message can refer to them. */
        comments: z.exactOptional(z.array(diffCommentSchema).max(MAX_COMMENTS)),
        /** Passages of earlier responses that the reply is about. */
        citations: z.exactOptional(z.array(citationSchema).max(MAX_CITATIONS)),
      })
      .refine(
        ({ message, attachments, comments, citations }) =>
          message !== "" ||
          Boolean(attachments?.length) ||
          Boolean(comments?.length) ||
          Boolean(citations?.length),
        {
          path: ["message"],
          message: "Enter a reply, attach an image, add a comment, or cite a response",
        },
      ),
    z.object({ task: taskSchema }),
  ),
  "runs.list": operation(
    "runs.list",
    z.object({
      taskId: z.exactOptional(uuidV7Schema),
    }),
    z.object({
      runs: z.array(runSchema),
    }),
  ),
  "events.list": operation(
    "events.list",
    z.object({
      taskId: uuidV7Schema,
      afterId: z.exactOptional(uuidV7Schema),
      beforeId: z.exactOptional(uuidV7Schema),
      order: z.exactOptional(z.enum(["asc", "desc"])),
      limit: z.exactOptional(z.number().int().min(1).max(500)),
    }),
    z.object({ events: z.array(eventSchema) }),
  ),
  "settings.get": operation(
    "settings.get",
    z.object(settingIdentity).superRefine(checkSettingScope),
    z.object({ setting: settingSchema.nullable() }),
  ),
  "settings.update": operation(
    "settings.update",
    z.object({ ...settingIdentity, value: z.json() }).superRefine(checkSettingScope),
    z.object({ setting: settingSchema }),
  ),
} as const;

export type Operations = typeof operations;

export type OperationName = keyof Operations;

function operation<I extends z.ZodType, O extends z.ZodType>(name: string, input: I, output: O) {
  return { name, input, output };
}
