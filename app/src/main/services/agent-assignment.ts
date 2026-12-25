import { agentProviderSchema, type Task } from "#schema";

import type { Database } from "../db/connection.js";
import { createSettingsRepository } from "../repositories/settings.js";
import { ApiError } from "../ipc/router.js";

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** Resolve defaults once, when a task first enters the queue. */
export function assignTaskAgent(db: Database, task: Task): Task {
  const settings = createSettingsRepository(db);
  function defaults(scope: "app" | "project", projectId: string | null) {
    const setting = settings.find({ scope, projectId, key: "agent.defaults" });
    return fields(setting?.deletedAt === null ? setting.value : null);
  }
  const app = defaults("app", null);
  const project = defaults("project", task.projectId);
  const selectedProvider = agentProviderSchema.safeParse(
    task.provider ?? text(project["provider"]) ?? text(app["provider"]) ?? "codex",
  );
  if (!selectedProvider.success) throw new ApiError("invalid_input", "Invalid default agent.");
  const provider = selectedProvider.data;
  const projectMatches = !project["provider"] || project["provider"] === provider;
  const appMatches = !app["provider"] || app["provider"] === provider;
  return {
    ...task,
    provider,
    model:
      task.model ??
      (projectMatches ? text(project["model"]) : null) ??
      (appMatches ? text(app["model"]) : null),
    effortLevel:
      task.effortLevel ??
      (projectMatches ? text(project["effortLevel"]) : null) ??
      (appMatches ? text(app["effortLevel"]) : null),
  };
}
