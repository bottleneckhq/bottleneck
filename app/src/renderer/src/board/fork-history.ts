import type { Event, Task } from "#schema";

import { api } from "../api";
import { activityTurns, type ActivityTurn } from "./activity-events";

type ForkPoint = NonNullable<Task["forkedFrom"]>;

interface HistorySegment {
  task: Task;
  turns: ActivityTurn[];
}

const pageSize = 100;
const messageKinds = new Set(["user.message", "user.answer", "agent.message", "run.exited"]);

async function readThroughResponse({ taskId, eventId }: ForkPoint, signal: AbortSignal) {
  const history: Event[] = [];
  let afterId: string | undefined;
  while (!signal.aborted) {
    const { events } = await api.call("events.list", {
      taskId,
      limit: pageSize,
      ...(afterId === undefined ? {} : { afterId }),
    });
    const end = events.findIndex(({ id, kind }) => id === eventId && kind === "run.exited");
    if (end !== -1) return history.concat(events.slice(0, end + 1));
    afterId = events.at(-1)?.id;
    if (events.length < pageSize || !afterId || afterId >= eventId) break;
    history.push(...events);
  }
  return null;
}

export async function readForkHistory(fork: ForkPoint, signal: AbortSignal) {
  const segments: HistorySegment[] = [];
  const visited = new Set<string>();
  let point: ForkPoint | undefined = fork;
  while (point && !visited.has(point.taskId) && !signal.aborted) {
    const taskId: string = point.taskId;
    const eventId = point.eventId;
    visited.add(taskId);
    try {
      const { task } = await api.call("tasks.get", { id: taskId });
      const events = await readThroughResponse(point, signal);
      if (!events) break;

      const { turns } = activityTurns(events, false);
      const end = turns.findIndex((turn) => turn.events.some(({ id }) => id === eventId));
      // The forked response doesn't answer replies queued during its turn.
      const messages = turns.slice(0, end + 1).map((turn) => ({
        ...turn,
        events: turn.events.filter(
          ({ kind, message }) => messageKinds.has(kind) && Boolean(message?.trim()),
        ),
      }));
      segments.push({
        task,
        turns: messages.filter(
          ({ original, prompts, events }) => original || prompts.length > 0 || events.length > 0,
        ),
      });
      point = task.forkedFrom;
    } catch {
      break;
    }
  }
  return { segments: segments.reverse(), incomplete: point !== undefined };
}
