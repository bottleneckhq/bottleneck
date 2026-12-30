import { uuidv7, type Event } from "#schema";
import { describe, expect, it } from "vitest";

import {
  activityTurns,
  formatDuration,
  shortTime,
  taskActivityRows,
  visibleActivityEvents,
  workLabel,
} from "./activity-events";

const taskId = uuidv7();
const deviceId = uuidv7();
function event(kind: string, message: string, runId: string | null): Event {
  return {
    id: uuidv7(),
    taskId,
    runId,
    kind,
    message,
    data: {},
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
    deviceId,
  };
}

describe("task detail activity", () => {
  it("shows the final response once, after the task status update, without usage lines", () => {
    const runId = uuidv7();
    const commentary = event("agent.message", "Checking the files", runId);
    const command = event("agent.command", "Raw tool output", runId);
    const response = "Implemented the changes.\n\nChecks passed.";
    const message = event("agent.message", response, runId);
    const usage = event("run.usage", "Codex turn completed", runId);
    const status = event("task.status_changed", "working → pending_approval", null);
    const completion = event("run.exited", response, runId);
    const history = [commentary, command, message, usage, status, completion];

    expect(visibleActivityEvents(history)).toEqual([commentary, status, completion]);
    // Rendering must leave the raw history intact for pagination cursors.
    expect(history).toEqual([commentary, command, message, usage, status, completion]);
  });

  it("consolidates when completion arrives and when the duplicate is on an older page", () => {
    const runId = uuidv7();
    const message = event("agent.message", "Final response", runId);
    const status = event("task.status_changed", "working → pending_approval", null);
    const completion = event("run.exited", message.message!, runId);

    expect(visibleActivityEvents([message])).toEqual([message]);
    expect(visibleActivityEvents([message, status, completion])).toEqual([status, completion]);
    expect(visibleActivityEvents([status, completion])).toEqual([status, completion]);
    expect(visibleActivityEvents([message, status, completion])).toEqual([status, completion]);
  });

  it("keeps identical output from separate runs and user messages", () => {
    const firstRun = uuidv7();
    const secondRun = uuidv7();
    const message = event("agent.message", "Done", firstRun);
    const completion = event("run.exited", "Done", firstRun);
    const reply = event("user.message", "Done", null);
    const liveMessage = event("agent.message", "Done", secondRun);

    expect(visibleActivityEvents([message, completion, reply, liveMessage])).toEqual([
      completion,
      reply,
      liveMessage,
    ]);
    const nextCompletion = event("run.exited", "Done", secondRun);
    expect(
      visibleActivityEvents([message, completion, reply, liveMessage, nextCompletion]),
    ).toEqual([completion, reply, nextCompletion]);
  });

  it("preserves partial output and diagnostics when a run fails or is stopped", () => {
    const runId = uuidv7();
    const message = event("agent.message", "Changes made so far", runId);
    const error = event("agent.error", "Permission denied", runId);
    const completion = event("run.exited", "Permission denied", runId);
    expect(visibleActivityEvents([message, error, completion])).toEqual([
      message,
      error,
      completion,
    ]);
    const stopped = event("run.exited", "Codex stopped", runId);
    expect(visibleActivityEvents([message, stopped])).toEqual([message, stopped]);
  });

  it("preserves distinct commentary even when it contains the final response", () => {
    const runId = uuidv7();
    const commentary = event("agent.message", "Done with the first step", runId);
    const completion = event("run.exited", "Done", runId);
    expect(visibleActivityEvents([commentary, completion])).toEqual([commentary, completion]);
  });
});

it("shows that a summary is being written only until it ends", () => {
  const started = event("agent.handoff_started", "Claude is summarizing", null);
  const note = event("agent.handoff_summary", "The box is in the header.", null);
  expect(visibleActivityEvents([started])).toEqual([started]);
  expect(visibleActivityEvents([started, note])).toEqual([note]);
});

describe("task detail work summaries", () => {
  it("groups completed work and keeps the final response, replies and diagnostics visible", () => {
    const runId = uuidv7();
    const start = event("run.started", "Starting Codex", runId);
    const step = event("agent.message", "Checking the files", runId);
    const command = event("agent.command_started", "Running: pnpm test", runId);
    const reply = event("user.answer", "Yes", runId);
    const error = event("agent.error", "Warning", runId);
    const message = event("agent.message", "All done", runId);
    const exit = { ...event("run.exited", "All done", runId), createdAt: 110_000 };
    const live = event("agent.message", "Starting the follow-up", uuidv7());
    const history = [start, step, reply, command, error, message, exit, live];

    expect(taskActivityRows(history)).toEqual([
      { type: "event", event: reply },
      { type: "event", event: error },
      {
        type: "work",
        exit,
        finishedAt: 110_000,
        durationMs: 109_000,
        steps: [
          { type: "event", event: step },
          { type: "commands", events: [command] },
        ],
      },
      { type: "event", event: exit },
      { type: "event", event: live },
    ]);
    expect(taskActivityRows([start, step, command])).toEqual([
      { type: "event", event: step },
      { type: "commands", events: [command] },
    ]);
  });

  it("hides routine status and setup events while retaining permission requests and failures", () => {
    const runId = uuidv7();
    const routine = [
      event("task.created", "Task created", null),
      event("task.updated", "Task updated", null),
      event("task.status_changed", "Moved to queued", null),
      event("task.status_changed", "Moved to working", null),
      event("permission.selected", "Selected native mode: plan; sandbox required", runId),
      event("run.session", "Codex session started", runId),
      event("permission.effective", "Native mode active: plan; sandbox enabled", runId),
      event("task.status_changed", "Moved to pending approval", null),
    ];
    const request = event("permission.requested", "Permission request 1 (command)", runId);
    const failure = event("permission.change_failed", "Could not activate native mode", runId);
    const warning = event("agent.status", "Switch this task out of Plan mode when ready", runId);
    const history = [...routine, request, failure, warning];

    expect(taskActivityRows(history)).toEqual(
      [request, failure, warning].map((event) => ({ type: "event", event })),
    );
  });

  it("keeps worktree creation and failures while hiding preparation and save confirmations", () => {
    const preparing = event("workspace.staged", "Preparing bottleneck/task", null);
    const created = event("workspace.created", "Created bottleneck/task from develop", null);
    const saved = event("workspace.committed", "Saved changes to bottleneck/task", null);
    const failure = event("workspace.save_failed", "Could not save this turn", null);
    const history = [preparing, created, saved, failure];

    expect(taskActivityRows(history)).toEqual([
      { type: "event", event: created },
      { type: "event", event: failure },
    ]);
  });

  it("groups worktrees made together, apart from restored ones", () => {
    const created = ["app", "api", "web"].map((name) =>
      event("workspace.created", `Created bottleneck/task in ${name} from main`, null),
    );
    const restored = event("workspace.restored", "Restored the worktree", null);

    expect(taskActivityRows([...created, restored])).toEqual([
      { type: "worktrees", events: created },
      { type: "event", event: restored },
    ]);
  });

  it("groups consecutive commands across hidden results and keeps separate runs apart", () => {
    const runId = uuidv7();
    const first = event("agent.command_started", "Running: git status", runId);
    const result = event("agent.command", "Raw output", runId);
    const second = event("agent.command_started", "Running: git diff", runId);
    const note = event("agent.status", "Checking changes", runId);
    const third = event("agent.command_started", "Running: pnpm test", runId);
    const nextRun = event("agent.command_started", "Running: pnpm build", uuidv7());

    expect(taskActivityRows([first, result, second, note, third, nextRun])).toEqual([
      { type: "commands", events: [first, second] },
      { type: "event", event: note },
      { type: "commands", events: [third] },
      { type: "commands", events: [nextRun] },
    ]);
  });

  it("uses saved run timing when the start is on an older page", () => {
    const runId = uuidv7();
    const step = event("agent.files", "Changed app.ts", runId);
    const exit = event("run.exited", "Done", runId);
    const runs = [{ id: runId, timing: { startedAt: 0, finishedAt: 62_000 } }];
    const summary = {
      type: "work",
      exit,
      finishedAt: 62_000,
      durationMs: 62_000,
      steps: [{ type: "event", event: step }],
    };
    expect(taskActivityRows([step, exit], runs)).toEqual([summary, { type: "event", event: exit }]);
    const start = event("run.started", "Starting Codex", runId);
    expect(taskActivityRows([start, step, exit], runs)).toEqual([
      summary,
      { type: "event", event: exit },
    ]);
  });

  it.each([
    [300, "<1s"],
    [7_000, "7s"],
    [109_999, "1m 49s"],
    [3_720_000, "1h 2m"],
  ])("formats %d milliseconds as %s", (duration, label) => {
    expect(formatDuration(duration)).toBe(label);
  });

  it("counts what a run did", () => {
    const command = event("agent.command_started", "Running: git status", "run");
    const note = event("agent.message", "Checking", "run");
    expect(workLabel([{ type: "commands", events: [command, command] }])).toBe("2 commands");
    expect(
      workLabel([
        { type: "event", event: note },
        { type: "commands", events: [command] },
      ]),
    ).toBe("1 command, 1 update");
    expect(workLabel([])).toBe("");
  });

  it("shows the time today and the date before that", () => {
    const now = new Date(2026, 11, 28, 22, 0).getTime();
    expect(shortTime(new Date(2026, 11, 28, 9, 5).getTime(), now)).toContain("05");
    expect(shortTime(new Date(2026, 11, 26, 9, 5).getTime(), now)).toContain("26");
  });
});

describe("task detail turns", () => {
  const run = (id: string) => ({
    start: event("run.started", "Starting", id),
    step: event("agent.message", "Working", id),
    exit: event("run.exited", "Done", id),
  });
  const shape = (...args: Parameters<typeof activityTurns>) => {
    const { turns, waiting } = activityTurns(...args);
    return {
      turns: turns.map(({ original, prompts, events }) => [
        original,
        prompts.map(({ message }) => message),
        events.length,
      ]),
      waiting: waiting.map(({ message }) => message),
    };
  };

  it("starts a turn at the original prompt and at each reply", () => {
    const [a, b] = [run("a"), run("b")];
    const reply = event("user.message", "Next", null);
    const history = [a.start, a.step, a.exit, reply, b.start, b.exit];
    expect(shape(history, false)).toEqual({
      turns: [
        [true, [], 3],
        [false, ["Next"], 2],
      ],
      waiting: [],
    });
    expect(activityTurns(history, false).turns[1]?.id).toBe(reply.id);
    expect(shape([], false)).toEqual({ turns: [[true, [], 0]], waiting: [] });
  });

  it("holds replies sent during a run for the next turn, together", () => {
    const [a, b] = [run("a"), run("b")];
    const first = event("user.message", "One", null);
    const second = event("user.message", "Two", null);
    expect(shape([a.start, first, a.step, second], false)).toEqual({
      turns: [[true, [], 2]],
      waiting: ["One", "Two"],
    });
    expect(shape([a.start, first, a.step, second, a.exit, b.start], false)).toEqual({
      turns: [
        [true, [], 3],
        [false, ["One", "Two"], 1],
      ],
      waiting: [],
    });
  });

  it("releases held replies when a run ends without recording it", () => {
    const [a, b] = [run("a"), run("b")];
    const reply = event("user.message", "Next", null);
    const next = [
      [true, [], 1],
      [false, ["Next"], expect.any(Number)],
    ];
    expect(shape([a.start, reply, b.start], false).turns).toEqual(next);
    expect(shape([a.start, reply], false, [{ id: "a", status: "exited" }]).turns).toEqual(next);
    expect(shape([a.start, reply], false, [{ id: "a", status: "running" }]).waiting).toEqual([
      "Next",
    ]);
  });

  it("keeps a message typed into a run's terminal, an answer, and a retry in the same turn", () => {
    const [a, b] = [run("a"), run("b")];
    const steer = event("user.message", "Also this", "a");
    const answer = event("user.answer", "Yes", "a");
    const history = [a.start, steer, answer, a.exit, b.start, b.exit];
    expect(shape(history, false)).toEqual({ turns: [[true, [], 6]], waiting: [] });
  });

  it("leaves the prompt off a first turn whose start has not loaded", () => {
    const a = run("a");
    const reply = event("user.message", "Next", null);
    expect(shape([a.step, a.exit, reply], true).turns).toEqual([
      [false, [], 2],
      [false, ["Next"], 0],
    ]);
    // Nothing came before the reply on this page, so there is no earlier turn to show.
    expect(shape([reply], true).turns).toEqual([[false, ["Next"], 0]]);
  });
});
