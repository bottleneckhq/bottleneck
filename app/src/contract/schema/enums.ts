import { z } from "zod";

/** Task lifecycle. `done` is the successful terminal state; abandoning a task is a tombstone. */
export const taskStatuses = [
  "draft",
  "queued",
  "working",
  "needs_input",
  "pending_approval",
  "done",
] as const;

export const taskStatusSchema = z.enum(taskStatuses);

export type TaskStatus = z.infer<typeof taskStatusSchema>;

/**
 * Why a task is in `needs_input`. Plan approval is `pending_approval`, not a reason.
 * `question` is the agent waiting on an answer. `permission` is a tool or command
 * prompt. `auth` is a CLI that needs sign-in. `budget` is an effort cap waiting
 * on the user.
 */
export const taskNeedsInputReasons = ["question", "permission", "auth", "budget"] as const;

export const taskNeedsInputReasonSchema = z.enum(taskNeedsInputReasons);

export type TaskNeedsInputReason = z.infer<typeof taskNeedsInputReasonSchema>;

/** One agent attempt. `exited` is the only status that carries an exit reason. */
export const runStatuses = ["pending", "running", "needs_input", "exited"] as const;

export const runStatusSchema = z.enum(runStatuses);

export type RunStatus = z.infer<typeof runStatusSchema>;

export const runExitReasons = [
  "completed",
  "error",
  "cancelled",
  "budget_exceeded",
  "timeout",
  "crashed",
] as const;

export const runExitReasonSchema = z.enum(runExitReasons);

export type RunExitReason = z.infer<typeof runExitReasonSchema>;

/** Who owns a run's process: the desktop app, or a session the user opened outside it. */
export const runOrigins = ["app", "external"] as const;

export const runOriginSchema = z.enum(runOrigins);

export type RunOrigin = z.infer<typeof runOriginSchema>;

/** `custom` is any CLI that is not a first-class provider. */
export const agentProviders = [
  "claude",
  "codex",
  "grok",
  "antigravity",
  "opencode",
  "custom",
] as const;

export const agentProviderSchema = z.enum(agentProviders);

export type AgentProvider = z.infer<typeof agentProviderSchema>;

export const artifactKinds = ["branch", "worktree", "diff", "attachment"] as const;

export const artifactKindSchema = z.enum(artifactKinds);

export type ArtifactKind = z.infer<typeof artifactKindSchema>;

export const settingScopes = ["app", "project"] as const;

export const settingScopeSchema = z.enum(settingScopes);

export type SettingScope = z.infer<typeof settingScopeSchema>;
