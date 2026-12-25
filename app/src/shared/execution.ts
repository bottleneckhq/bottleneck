export type RepositoryAccess = "read-only" | "workspace-write";

export const executionKey = (taskId: string) => `tasks.${taskId}.execution`;
export const permissionModeKey = (taskId: string) => `tasks.${taskId}.permissionMode`;
/** The question a task is waiting on, kept so it can be answered after its process ends. */
export const pausedQuestionKey = (taskId: string) => `tasks.${taskId}.pausedQuestion`;

export function readAccess(value: unknown): RepositoryAccess {
  if (value === null || value === undefined) return "workspace-write";
  return value !== null &&
    typeof value === "object" &&
    "sandbox" in value &&
    value.sandbox === "workspace-write"
    ? "workspace-write"
    : "read-only";
}

export interface ExecutionLimits {
  /** Most agents running at once across all projects, or null for no limit. */
  global: number | null;
  /** Most agents running at once within one project. */
  perProject: number;
}

export const executionLimitsKey = "execution.limits";
export const maxExecutionLimit = 32;
export const defaultExecutionLimits: ExecutionLimits = { global: null, perProject: 1 };

export function validExecutionLimit(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= maxExecutionLimit
  );
}

/** Settings values are JSON; a missing or invalid field falls back to its default. */
export function readExecutionLimits(value: unknown): ExecutionLimits {
  const fields =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const limit = <K extends keyof ExecutionLimits>(key: K) => {
    const saved = fields[key];
    return validExecutionLimit(saved) ? saved : defaultExecutionLimits[key];
  };
  return { global: limit("global"), perProject: limit("perProject") };
}
