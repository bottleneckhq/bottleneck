import type { Event, Run } from "#schema";

/** Who sent a message: the user, or a board column with instructions for the agent. */
export function messageSender(event: Event | undefined): string {
  const column = event?.data["boardColumn"];
  return typeof column === "string" ? column : "You";
}

/** What a summary for the next agent ends with, or is replaced by. */
const handoffKinds = new Set([
  "agent.handoff_started",
  "agent.handoff_summary",
  "agent.handoff_failed",
  "run.started",
]);

export function visibleActivityEvents(events: readonly Event[]): Event[] {
  const finalMessages = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "run.exited" && event.runId && event.message)
      finalMessages.set(event.runId, event.message);
  }
  const summarizing = events.filter((event) => handoffKinds.has(event.kind)).at(-1);
  // Completion repeats the final response after the task's status change. Keep that
  // last entry, including when older pages containing its duplicate are loaded.
  return events.filter(
    (event) =>
      event.kind !== "agent.command" &&
      event.kind !== "run.usage" &&
      // Only while it is still happening; the note, or why there is none, replaces it.
      (event.kind !== "agent.handoff_started" || event === summarizing) &&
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
  | { type: "event"; event: Event }
  | { type: "commands"; events: [Event, ...Event[]] }
  /** Several made together, one per directory. A single one stays an event. */
  | { type: "worktrees"; events: [Event, ...Event[]] };
export type TaskActivityRow = ActivityStep | WorkRow;

const workKinds = new Set([
  "agent.status",
  "agent.output",
  "agent.message",
  "agent.command_started",
  "agent.files",
]);

const worktreeKinds = new Set(["workspace.created", "workspace.restored"]);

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
  "side.answer",
  "side.failed",
]);

function activitySteps(events: readonly Event[]): ActivityStep[] {
  const steps: ActivityStep[] = [];
  for (const event of visibleActivityEvents(events)) {
    if (hiddenTaskActivityKinds.has(event.kind)) continue;
    // A side question's follow-ups are in the chat that its first question opens.
    if (event.kind === "side.question" && event.data["chatId"]) continue;
    const last = steps.at(-1);
    if (worktreeKinds.has(event.kind)) {
      if (last?.type === "worktrees" && last.events[0].kind === event.kind) last.events.push(event);
      else if (last?.type === "event" && last.event.kind === event.kind)
        steps[steps.length - 1] = { type: "worktrees", events: [last.event, event] };
      else steps.push({ type: "event", event });
      continue;
    }
    if (event.kind !== "agent.command_started") {
      steps.push({ type: "event", event });
      continue;
    }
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

/** What was asked, and the work and responses that followed. */
export interface ActivityTurn {
  /** Stable while newer activity arrives. */
  id: string;
  /** Starts with the task's original prompt, which is not an event. */
  original: boolean;
  /** Messages the turn answers. Several were sent before it could start. */
  prompts: Event[];
  events: Event[];
}

/**
 * Splits raw history into turns. A message sent while an agent runs belongs to the next turn, so it
 * stays in `waiting` until that run ends. One with a run's id was typed into that run's terminal and
 * is part of it. While older pages are still to load, the first turn has no prompt.
 */
export function activityTurns(
  events: readonly Event[],
  hasOlder: boolean,
  runs: readonly Pick<Run, "id" | "status">[] = [],
): { turns: ActivityTurn[]; waiting: Event[] } {
  let current: ActivityTurn = {
    id: hasOlder ? "partial" : "original",
    original: !hasOlder,
    prompts: [],
    events: [],
  };
  const turns = [current];
  const finished = new Set<string>();
  let running: string | null = null;
  /** Messages before the first run are part of the same request. */
  let ran = hasOlder;
  let waiting: Event[] = [];
  const begin = (prompts: Event[]) => {
    current = { id: prompts[0]!.id, original: false, prompts, events: [] };
    turns.push(current);
    ran = false;
    waiting = [];
  };

  for (const event of events) {
    const { kind, runId } = event;
    if (kind === "user.message" && !runId) {
      if (running) waiting.push(event);
      else if (ran) begin([event]);
      else current.prompts.push(event);
      continue;
    }
    if (runId && kind !== "run.exited" && !finished.has(runId)) {
      // The run before this one never recorded that it ended.
      if (runId !== running && waiting.length > 0) begin(waiting);
      running = runId;
    }
    if (runId) ran = true;
    current.events.push(event);
    if (kind !== "run.exited") continue;
    if (runId) finished.add(runId);
    running = null;
    if (waiting.length > 0) begin(waiting);
  }
  const last = runs.find(({ id }) => id === running);
  if (last?.status === "exited" && waiting.length > 0) begin(waiting);
  return {
    turns: turns.filter(
      (turn) => turn.original || turn.prompts.length > 0 || turn.events.length > 0,
    ),
    waiting,
  };
}

/** What a finished run did, such as `3 commands`. */
export function workLabel(steps: readonly ActivityStep[]): string {
  let commands = 0;
  let updates = 0;
  for (const step of steps) {
    if (step.type === "commands") commands += step.events.length;
    else updates++;
  }
  const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;
  return [commands && count(commands, "command"), updates && count(updates, "update")]
    .filter(Boolean)
    .join(", ");
}

/** An elapsed time such as `2m 19s`. */
export function formatDuration(durationMs: number): string {
  const seconds = Math.floor(durationMs / 1000);
  if (seconds <= 0) return "<1s";
  return [
    [Math.floor(seconds / 3600), "h"] as const,
    [Math.floor((seconds % 3600) / 60), "m"] as const,
    [seconds % 60, "s"] as const,
  ]
    .filter(([value]) => value !== 0)
    .map(([value, unit]) => `${value}${unit}`)
    .join(" ");
}

/** The time of day, or the date once the day has passed. */
export function shortTime(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export const fullTime = (timestamp: number): string =>
  new Date(timestamp).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
