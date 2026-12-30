/** Where the draft tasks go: an epic made for them, the planning task's own epic, or none. */
export const delegateEpics = ["new", "current", "none"] as const;
export type DelegateEpic = (typeof delegateEpics)[number];

/** Asks a started task's agent to split its work into draft tasks. */
export interface DelegateRequest {
  taskId: string;
  epic: DelegateEpic;
  /** What the user wants from the split, in their words. May be empty. */
  message: string;
}
