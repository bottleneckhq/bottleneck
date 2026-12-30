import type { Event, Run } from "#schema";
import { expect, it } from "vitest";

import { copiesSession, forkableRun, forkAgent, latestForkPoint } from "./fork-task";

const event = (kind: string, message: string | null = "Done") =>
  ({ id: "event", runId: "run", kind, message }) as Event;
const run = (changes: Partial<Run> = {}) =>
  ({
    id: "run",
    provider: "claude",
    model: "claude-opus-5-6",
    effort: { level: "high", maxTurns: null, maxCostUsd: null, maxTokens: null },
    sessionId: "session",
    exitReason: "completed",
    ...changes,
  }) as Run;

it("offers only completed responses that may be sent to another session", () => {
  const completed = run();
  expect(forkableRun(event("run.exited"), [completed])).toBe(completed);
  expect(forkableRun(event("run.exited"))).toBeUndefined();
  expect(forkableRun(event("run.exited", null), [completed])).toBeUndefined();
  expect(forkableRun(event("agent.message"), [completed])).toBeUndefined();
  expect(forkableRun(event("run.exited"), [run({ exitReason: "error" })])).toBeUndefined();
  expect(forkableRun(event("run.exited"), [run({ provider: "antigravity" })])).toBeUndefined();
});

it("uses the latest eligible response and the prompt it answered", () => {
  const completed = run();
  const response = event("run.exited");
  const failed = run({ id: "failed", exitReason: "error" });
  const turns = [
    { id: "original", original: true, prompts: [], events: [event("agent.message")] },
    {
      id: "reply",
      original: false,
      prompts: [event("user.message", "Follow up")],
      events: [response],
    },
    {
      id: "failed",
      original: false,
      prompts: [event("user.message", "Try again")],
      events: [{ ...event("run.exited"), runId: failed.id }],
    },
  ];
  expect(latestForkPoint("task", turns, [completed, failed], "Start here")).toEqual({
    taskId: "task",
    response,
    run: completed,
    prompt: "Follow up",
  });
  expect(latestForkPoint("task", turns, [failed], "Start here")).toBeNull();
});

it("copies only Claude and Codex sessions", () => {
  expect(copiesSession(run())).toBe(true);
  expect(copiesSession(run({ provider: "codex" }))).toBe(true);
  expect(copiesSession(run({ sessionId: null }))).toBe(false);
  expect(copiesSession(run({ provider: "grok" }))).toBe(false);
});

it("keeps the response's agent unless it shouldn't be sent replayed history", () => {
  const defaults = { provider: "codex", model: "deep", effortLevel: "low" } as const;
  expect(forkAgent(run(), defaults)).toEqual({
    provider: "claude",
    model: "claude-opus-5-6",
    effortLevel: "high",
  });
  expect(forkAgent(run({ model: "cli-default" }), defaults).model).toBeNull();
  const opencode = run({ provider: "opencode" });
  expect(forkAgent(opencode, defaults)).toEqual(defaults);
  expect(forkAgent(opencode, { ...defaults, provider: "opencode" })).toEqual({
    provider: "claude",
    model: null,
    effortLevel: null,
  });
});
