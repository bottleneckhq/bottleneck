import type { AgentProvider, Run, Task } from "#schema";

import {
  readSwitchPreference,
  sameModel,
  switchPreferenceKey,
  type SwitchOptions,
  type SwitchOptionsRequest,
} from "../../shared/agent-switch.js";
import type { ResumeEstimate, ResumeProvider } from "../../shared/ipc.js";
import type { Database } from "../db/connection.js";
import { createRunsRepository } from "../repositories/runs.js";
import type { SettingsService } from "../services/settings.js";
import type { TasksService } from "../services/tasks.js";
import type { ModelPrices, PriceLookup } from "../usage/prices.js";
import { canSummarize, pendingSwitch, resumableSession, type AgentSwitch } from "./agent-switch.js";
import { sessionState, switchChoices, type SessionState } from "./switch-context.js";
import { switchedTurn } from "./task-turn.js";
import { lastOwnStart, separateRunIds } from "./turn-events.js";

/** Each provider's ID on models.dev. OpenCode's models come from many. */
const vendors: Partial<Record<AgentProvider, string>> = {
  claude: "anthropic",
  codex: "openai",
  grok: "xai",
};

/** Enough for an estimate; providers count tokens differently. */
const tokensIn = (text: string) => Math.ceil(text.length / 4);

/** Describes the ways a started task's context can reach another model or agent. */
export function createSwitchOptions(
  db: Database,
  deviceId: string,
  tasks: Pick<TasksService, "get">,
  settings: Pick<SettingsService, "get">,
  prices: ModelPrices,
  readCache: (
    task: Task,
    provider: ResumeProvider,
    sessionId: string,
  ) => Promise<ResumeEstimate["cache"] | null>,
  now = Date.now,
) {
  const runs = createRunsRepository(db);
  const priceOf = ({ find }: PriceLookup, provider: AgentProvider, model: string | null) => {
    const vendor = vendors[provider];
    return vendor && model ? find(vendor, model) : null;
  };
  const stateOf = async (task: Task, run: Run): Promise<SessionState> =>
    sessionState(
      canSummarize(run.provider) && run.sessionId
        ? await readCache(task, run.provider, run.sessionId)
        : null,
      now(),
    );

  return async ({
    taskId,
    provider,
    model,
    defaultModel,
  }: SwitchOptionsRequest): Promise<SwitchOptions | null> => {
    const task = tasks.get(taskId);
    const separate = separateRunIds(db, taskId);
    const history = runs.list({ taskId }).filter((run) => !separate.has(run.id));
    const start = lastOwnStart(db, taskId);
    const from = history.find((run) => run.id === start?.["run_id"]);
    if (!from || task.conversation) return null;
    const session = resumableSession(history, from, deviceId, provider, model);
    const exact = (model: string | null) => (sameModel(model, null) ? defaultModel : model);
    const change: AgentSwitch = { from, provider, model, context: "new", session, summary: null };
    const [lookup, resumable, last] = await Promise.all([
      prices.get(),
      session && stateOf(task, session.run),
      from.sessionId && from.deviceId === deviceId && canSummarize(from.provider)
        ? stateOf(task, from)
        : null,
    ]);
    const promptTokens = (next: Partial<AgentSwitch>) =>
      tokensIn(switchedTurn(db, task, { ...change, ...next }).prompt);
    const { choices, preselected } = switchChoices({
      preference: readSwitchPreference(
        settings.get({ scope: "app", projectId: null, key: switchPreferenceKey })?.value,
      ),
      from: { provider: from.provider, price: priceOf(lookup, from.provider, from.model) },
      to: { provider, price: priceOf(lookup, provider, exact(model)) },
      summarizable: last,
      resumable:
        resumable && session
          ? {
              ...resumable,
              onTargetModel: exact(session.run.model) === exact(model),
              // The latest session gets only the reply. An earlier one also gets what it missed.
              promptTokens: session.latest ? 0 : promptTokens({ context: "full" }),
            }
          : null,
      recentTokens: promptTokens({}),
      exchangeTokens: promptTokens({ context: "summary", summary: { id: "", message: "" } }),
    });
    const isSaved = task.provider === provider && sameModel(task.model, model);
    // Without a saved choice, a new model resumes the session.
    const saved = isSaved ? (pendingSwitch(db, task, deviceId)?.context ?? "full") : null;
    return {
      choices,
      preselected,
      saved,
      earlierSession: session !== null && !session.latest,
    };
  };
}
