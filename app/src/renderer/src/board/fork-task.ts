import type { Event, Run, Task } from "#schema";
import { createContext, useContext, useState } from "react";

import { switchTargets } from "../../../shared/agent-switch";
import type { ActivityTurn } from "./activity-events";
import type { PromptCommand } from "./prompt-shortcuts";
import { selectDefaultProvider, type AgentDefaults } from "./preferences";

/** A finished response to fork from, the run that gave it, and the message it answered. */
export interface ForkPoint {
  taskId: string;
  response: Event;
  run: Run;
  prompt: string;
}

export const ForkNavigation = createContext<((point: ForkPoint) => void) | undefined>(undefined);

/**
 * The run behind an event, if it is a completed turn's response that can be forked. Google objects
 * to sending Antigravity's replies to other sessions.
 */
export function forkableRun(event: Event, runs: readonly Run[] = []): Run | undefined {
  if (event.kind !== "run.exited" || !event.message) return undefined;
  return runs.find(
    ({ id, exitReason, provider }) =>
      id === event.runId && exitReason === "completed" && provider !== "antigravity",
  );
}

export function latestForkPoint(
  taskId: string,
  turns: readonly ActivityTurn[],
  runs: readonly Run[] | undefined,
  prompt: string | null,
): ForkPoint | null {
  for (const turn of [...turns].reverse()) {
    for (const response of [...turn.events].reverse()) {
      const run = forkableRun(response, runs);
      if (run)
        return {
          taskId,
          response,
          run,
          prompt: turn.prompts.at(-1)?.message ?? (turn.original ? (prompt ?? "") : ""),
        };
    }
  }
  return null;
}

export function useForkCommand(taskId: string | undefined, answering: boolean) {
  const openFork = useContext(ForkNavigation);
  const [point, setPoint] = useState<ForkPoint | null>(null);
  const command: PromptCommand | undefined =
    openFork && point && point.taskId === taskId && !answering
      ? {
          name: "fork",
          detail: "Create a task from the latest forkable response",
          apply: (draft) => draft,
          open: () => openFork(point),
        }
      : undefined;
  return { command, setPoint };
}

/** Agents whose session can be copied. The others start from recent messages. */
export const copiesSession = ({ provider, sessionId }: Pick<Run, "provider" | "sessionId">) =>
  (provider === "claude" || provider === "codex") && sessionId !== null;

/** The agent that gave the response, or the default one if it shouldn't be sent replayed history. */
export function forkAgent(
  run: Pick<Run, "provider" | "model" | "effort">,
  defaults: AgentDefaults,
): Pick<Task, "provider" | "model" | "effortLevel"> {
  if (switchTargets.includes(run.provider))
    return {
      provider: run.provider,
      model: run.model === "cli-default" ? null : run.model,
      effortLevel: run.effort.level,
    };
  const target = switchTargets.includes(defaults.provider) ? defaults.provider : switchTargets[0]!;
  const { provider, model, effortLevel } = selectDefaultProvider(defaults, target);
  return { provider, model, effortLevel };
}
