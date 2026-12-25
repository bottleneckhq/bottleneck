import type { Task } from "#schema";

export interface AgentDraft {
  provider: string;
  model: string;
  effortLevel: string;
}

export interface TaskDraft extends AgentDraft {
  body: string;
}

export function draftFor(task?: Task): TaskDraft {
  return {
    body: task?.body ?? "",
    provider: task?.provider ?? "",
    model: task?.model ?? "",
    effortLevel: task?.effortLevel ?? "",
  };
}
