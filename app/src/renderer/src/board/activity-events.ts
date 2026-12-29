import type { Event, Run } from "#schema";

/** Who sent a message: the user, or a board column with instructions for the agent. */
export function messageSender(event: Event | undefined): string {
  const column = event?.data["boardColumn"];
  return typeof column === "string" ? column : "You";
}

export function visibleActivityEvents(events: readonly Event[]): Event[] {
  const finalMessages = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "run.exited" && event.runId && event.message)
      finalMessages.set(event.runId, event.message);
  }
  // Completion repeats the final response after the task's status change. Keep that
  // last entry, including when older pages containing its duplicate are loaded.
  return events.filter(
    (event) =>
      event.kind !== "agent.command" &&
      event.kind !== "run.usage" &&
      !(
        event.kind === "agent.message" &&
        event.runId &&
        event.message === finalMessages.get(event.runId)
      ),
  );
}

type WorkRow = {
  type: "work";
  exit: Event;
  finishedAt: number;
  durationMs: number;
  steps: ActivityStep[];
};
export type ActivityStep =
  { type: "event"; event: Event } | { type: "commands"; events: [Event, ...Event[]] };
export type TaskActivityRow = ActivityStep | WorkRow;

const workKinds = new Set([
  "agent.status",
  "agent.output",
  "agent.message",
  "agent.command_started",
  "agent.files",
]);

const hiddenTaskActivityKinds = new Set([
  "task.created",
  "task.updated",
  "task.status_changed",
  "task.moved",
  "run.started",
  "run.session",
  "permission.selected",
  "permission.effective",
  "workspace.staged",
  "workspace.committed",
]);

function activitySteps(events: readonly Event[]): ActivityStep[] {
  const steps: ActivityStep[] = [];
  for (const event of visibleActivityEvents(events)) {
    if (hiddenTaskActivityKinds.has(event.kind)) continue;
    if (event.kind !== "agent.command_started") {
      steps.push({ type: "event", event });
      continue;
    }
    const last = steps.at(-1);
    if (last?.type === "commands" && last.events[0].runId === event.runId) last.events.push(event);
    else steps.push({ type: "commands", events: [event] });
  }
  return steps;
}

export function taskActivityRows(
  events: readonly Event[],
  runs: readonly Pick<Run, "id" | "timing">[] = [],
): TaskActivityRow[] {
  const starts = new Map<string, number>();
  const timingByRun = new Map(runs.map((run) => [run.id, run.timing]));
  const completed = new Map<string, WorkRow>();
  for (const event of events) {
    if (!event.runId) continue;
    if (event.kind === "run.started") starts.set(event.runId, event.createdAt);
    if (event.kind !== "run.exited") continue;

    // The start event may be on a page that hasn't been loaded yet.
    const timing = timingByRun.get(event.runId);
    const startedAt = timing?.startedAt ?? starts.get(event.runId);
    const finishedAt = timing?.finishedAt ?? event.createdAt;
    if (startedAt === undefined || finishedAt < startedAt) continue;
    completed.set(event.runId, {
      type: "work",
      exit: event,
      finishedAt,
      durationMs: finishedAt - startedAt,
      steps: [],
    });
  }

  const rows: TaskActivityRow[] = [];
  for (const step of activitySteps(events)) {
    const event = step.type === "event" ? step.event : step.events[0];
    const work = event.runId ? completed.get(event.runId) : undefined;
    if (work && workKinds.has(event.kind)) {
      work.steps.push(step);
      continue;
    }
    if (work?.exit === event) rows.push(work);
    rows.push(step);
  }
  return rows;
}

export function workedFor(durationMs: number): string {
  const seconds = Math.floor(durationMs / 1000);
  if (seconds === 0) return "Worked for <1s";
  const parts = [
    [Math.floor(seconds / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "m"],
    [seconds % 60, "s"],
  ];
  return `Worked for ${parts
    .filter(([value]) => value !== 0)
    .map(([value, unit]) => `${value}${unit}`)
    .join(" ")}`;
}
