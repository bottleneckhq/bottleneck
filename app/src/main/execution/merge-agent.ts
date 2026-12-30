import type { Task } from "#schema";

import { switchTargets } from "../../shared/agent-switch.js";
import type { MergeAgent, ResumeEstimate, ResumeProvider } from "../../shared/ipc.js";
import type { Database } from "../db/connection.js";
import { createRunsRepository } from "../repositories/runs.js";
import { pendingSwitch } from "./agent-switch.js";
import { sessionState, smallSwitch } from "./switch-context.js";
import { taskTurnState } from "./task-turn.js";

/**
 * What the merge dialog offers for a turn that resolves conflicts. Null when that turn should just
 * be the task's next one: before a first turn, while a change of model or agent is waiting, or for
 * an agent that shouldn't be sent replayed history.
 */
export async function mergeAgent(
  db: Database,
  deviceId: string,
  task: Task,
  readCache: (
    task: Task,
    provider: ResumeProvider,
    sessionId: string,
  ) => Promise<ResumeEstimate["cache"] | null>,
  now: number,
): Promise<MergeAgent | null> {
  const last = createRunsRepository(db).list({ taskId: task.id }).at(-1);
  const provider = task.provider ?? last?.provider;
  if (!provider || !last || !switchTargets.includes(provider)) return null;
  if (pendingSwitch(db, task, deviceId)) return null;
  const { sessionId } = taskTurnState(db, task.id, deviceId, provider);
  const session = sessionState(
    sessionId && (provider === "claude" || provider === "codex")
      ? await readCache(task, provider, sessionId)
      : null,
    now,
  );
  return {
    provider,
    model: task.model,
    effort: task.effortLevel,
    canResume: sessionId !== null,
    suggestNewSession:
      sessionId === null || (session.warm === false && (session.contextTokens ?? 0) > smallSwitch),
    contextTokens: session.contextTokens,
  };
}
