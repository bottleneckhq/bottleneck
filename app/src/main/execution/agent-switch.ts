import type { SwitchContext } from "#api";
import type { AgentProvider, Run, Task } from "#schema";

import { sameModel } from "../../shared/agent-switch.js";
import { claudeModelVersion } from "../../shared/claude-models.js";
import type { Database } from "../db/connection.js";
import { createRunsRepository } from "../repositories/runs.js";
import { lastOwnStart, separateRunIds } from "./turn-events.js";

export const agentNames: Partial<Record<AgentProvider, string>> = {
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
  antigravity: "Antigravity",
  opencode: "OpenCode",
};

export const agentName = (provider: AgentProvider): string => agentNames[provider] ?? "The agent";

/** An agent with its model, such as "Claude Opus 5.6" or "Codex gpt-6.2-sol". */
export function agentLabel(provider: AgentProvider, model: string | null): string {
  const name = agentName(provider);
  if (sameModel(model, null)) return name;
  return `${name} ${claudeModelVersion(model!)?.label ?? model}`;
}

/**
 * Agents whose session can be resumed read-only to summarize it, from its prompt cache. Grok fixes
 * its sandbox when a session starts, so its session can't be made read-only for this.
 */
export const canSummarize = (provider: AgentProvider): provider is "claude" | "codex" =>
  provider === "claude" || provider === "codex";

/** The provider session a switched task can continue. */
export interface ResumableSession {
  id: string;
  /** The last run that used it. */
  run: Run;
  /** Whether the task's last turn was in this session, so it has missed nothing. */
  latest: boolean;
}

/** A started task's change of model or agent that no run has picked up yet. */
export interface AgentSwitch {
  /** The task's last run. */
  from: Run;
  provider: AgentProvider;
  model: string | null;
  /** How context is carried, after ruling out what isn't possible. */
  context: SwitchContext;
  /** For `full`. */
  session: ResumableSession | null;
  /** The note already written for this switch. */
  summary: { id: string; message: string } | null;
}

/** The session to continue: the last one on this model, or this agent's latest. */
export function resumableSession(
  runs: readonly Run[],
  from: Run,
  deviceId: string,
  provider: AgentProvider,
  model: string | null,
): ResumableSession | null {
  // Deleting first keeps the Map in order of last use.
  const sessions = new Map<string, Run>();
  for (const run of runs) {
    if (run.provider !== provider || run.deviceId !== deviceId || !run.sessionId) continue;
    sessions.delete(run.sessionId);
    sessions.set(run.sessionId, run);
  }
  const recent = [...sessions.values()].reverse();
  const run = recent.find((run) => sameModel(run.model, model)) ?? recent[0];
  return run?.sessionId
    ? {
        id: run.sessionId,
        run,
        latest: run.sessionId === from.sessionId && provider === from.provider,
      }
    : null;
}

/** The context picked since the last turn started: null when none was, undefined without a switch. */
function pickedContext(db: Database, taskId: string, since: string) {
  const row = db
    .prepare(
      `SELECT id, json_extract(data, '$.switchContext') AS context FROM events
       WHERE task_id = ? AND id > ? AND deleted_at IS NULL
         AND kind IN ('task.updated', 'task.status_changed')
         AND json_type(data, '$.switchContext') IS NOT NULL ORDER BY id DESC LIMIT 1`,
    )
    .get(taskId, since);
  return row && { id: String(row["id"]), context: row["context"] as SwitchContext | null };
}

/** Whether the user changed the model or agent after the last turn started. */
export const changedSinceStart = (db: Database, taskId: string): boolean =>
  pickedContext(db, taskId, String(lastOwnStart(db, taskId)?.["id"] ?? "")) !== undefined;

/**
 * What the next turn has to carry over, or null when it continues as usual. The agent conversation
 * decides about its own context, so it never has one.
 */
export function pendingSwitch(db: Database, task: Task, deviceId: string): AgentSwitch | null {
  const start = lastOwnStart(db, task.id);
  if (!start || task.conversation) return null;
  const separate = separateRunIds(db, task.id);
  const runs = createRunsRepository(db)
    .list({ taskId: task.id })
    .filter((run) => !separate.has(run.id));
  const from = runs.find((run) => run.id === start["run_id"]);
  if (!from) return null;
  const provider = task.provider ?? from.provider;
  const since = String(start["id"]);
  const picked = pickedContext(db, task.id, since);
  const moved = provider !== from.provider;
  // Without a choice, as from the CLI, a new model resumes the session like any other turn.
  if (!moved && (!picked?.context || sameModel(task.model, from.model))) return null;
  const session = resumableSession(runs, from, deviceId, provider, task.model);
  const latestEvent = (kind: string, afterId: string) =>
    db
      .prepare(
        "SELECT id, message FROM events WHERE task_id = ? AND kind = ? AND id > ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
      )
      .get(task.id, kind, afterId);
  const note = latestEvent(summaryKind, since);
  const summary = note ? { id: String(note["id"]), message: String(note["message"]) } : null;
  // A paid summary must never run without being picked in the app.
  let context = picked?.context ?? "new";
  if (context === "full" && !session) context = "new";
  // Already paid for, such as when its new agent then failed to start.
  if (context === "new" && summary) context = "summary";
  if (
    context === "summary" &&
    !summary &&
    (!canSummarize(from.provider) ||
      !from.sessionId ||
      from.deviceId !== deviceId ||
      latestEvent(summaryFailedKind, picked!.id))
  )
    context = "new";
  return { from, provider, model: task.model, context, session, summary };
}

export const summaryKind = "agent.handoff_summary";
export const summaryFailedKind = "agent.handoff_failed";

const contextLabels = {
  full: "Kept everything",
  summary: "Summary",
  new: "Recent messages",
} satisfies Record<SwitchContext, string>;

/** The divider shown in activity where the new model or agent took over. */
export function switchMessage({ from, provider, model, context, session }: AgentSwitch): string {
  const carried =
    context === "full" && !session?.latest
      ? "Continued its earlier session"
      : contextLabels[context];
  return `Switched from ${agentLabel(from.provider, from.model)} to ${agentLabel(provider, model)} · ${carried}`;
}
