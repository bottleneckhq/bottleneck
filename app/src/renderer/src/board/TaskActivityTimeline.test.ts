import type { Event } from "#schema";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { fullTime } from "./activity-events";
import { TaskActivityTimeline } from "./TaskActivityTimeline";
import { ReferenceNavigation } from "./open-reference";

// Rendering Markdown needs a DOM.
vi.mock("./Markdown", () => ({ Markdown: ({ text }: { text: string }) => text }));

const asked = new Date(2026, 11, 20, 21, 30).getTime();
const finished = new Date(2026, 11, 20, 21, 44).getTime();

function event(id: string, kind: string, changes: Partial<Event> = {}): Event {
  return {
    id,
    taskId: "task",
    runId: "run",
    deviceId: "device",
    kind,
    message: null,
    data: {},
    createdAt: finished,
    updatedAt: finished,
    deletedAt: null,
    ...changes,
  };
}

const turn = (id: string, prompts: Event[], events: Event[] = []) => ({
  id,
  original: id === "original",
  prompts,
  events,
});

const timeline = (props: Partial<ComponentProps<typeof TaskActivityTimeline>>) =>
  createElement(TaskActivityTimeline, {
    turns: [turn("original", [])],
    prompt: "Original prompt",
    promptCreatedAt: asked,
    imagesFor: () => null,
    openFile: () => {},
    ...props,
  });

const render = (props: Partial<ComponentProps<typeof TaskActivityTimeline>>) =>
  renderToStaticMarkup(timeline(props));

it("puts the time worked beside the folded commands and the finish time beside the response", () => {
  const command = (id: string, text: string) =>
    event(id, "agent.command_started", { message: `Running: ${text}` });
  const html = render({
    turns: [
      turn(
        "original",
        [],
        [
          command("first", "git status"),
          command("second", "git diff"),
          event("exit", "run.exited", { message: "All done." }),
        ],
      ),
    ],
    runs: [
      {
        id: "run",
        timing: { startedAt: finished - 139_000, finishedAt: finished },
      },
    ],
  });
  expect(html).toContain('title="Worked for 2m 19s">2m 19s</span>');
  expect(html).toContain("<summary>2 commands</summary>");
  expect(html).toContain('title="git status">git status</p>');
  expect(html).toContain(`title="Finished ${fullTime(finished)}"`);
  expect(html).toContain(">All done.</div>");
});

it("folds worktrees made together into one line that lists each", () => {
  const created = (id: string, message: string) =>
    event(id, "workspace.created", { runId: null, message });
  const html = render({
    turns: [
      turn(
        "original",
        [],
        [created("one", "Created task from main"), created("two", "Created task in api from main")],
      ),
    ],
  });
  expect(html).toMatch(
    /<summary>Created 2 worktrees<\/summary><ol>.*Created task in api from main/,
  );
});

it("folds every turn but the latest when asked, and keeps the latest prompt in view", () => {
  const turns = [
    turn("original", [], [event("one", "agent.message", { message: "First answer" })]),
    turn(
      "reply",
      [event("reply", "user.message", { runId: null, message: "Now add tests" })],
      [event("two", "agent.message", { message: "Second answer" })],
    ),
  ];
  const folded = render({ turns, fold: true });
  expect(folded).toMatch(/<details[^>]*><summary>.*Original prompt.*<\/summary><\/details>/);
  expect(folded).not.toContain("First answer");
  expect(folded).toContain(`aria-label="Latest prompt, ${fullTime(finished)}"`);
  expect(folded).toContain("Second answer");

  const open = render({ turns });
  expect(open).toContain(`aria-label="Prompt, ${fullTime(asked)}"`);
  expect(open).toContain("First answer");
});

it("keeps a message for the next turn apart from the turn that is running", () => {
  const html = render({
    waiting: [event("next", "user.message", { runId: null, message: "Then update the docs" })],
  });
  expect(html).toMatch(/Original prompt.*Next turn.*Then update the docs/);
});

it("shows a live row at the end of the activity only while compacting", () => {
  expect(render({ compacting: true })).toMatch(/Original prompt.*Context compacting…/);
  expect(render({})).not.toContain("Context compacting…");
});

it("shows the draft tasks a turn created as Markdown, for its links", () => {
  const id = "01946e85-0c00-7b12-9abc-0123456789ab";
  const html = render({
    turns: [
      turn(
        "original",
        [],
        [
          event("list", "task.delegated", {
            message: `Created 1 draft task.\n\n1. [Add the index](bottleneck-task#${id}) · Claude`,
          }),
        ],
      ),
    ],
  });
  // The browser renders the Markdown; plain entries have no container for it.
  expect(html).toMatch(/class="[^"]*markdown[^"]*">Created 1 draft task\./);
});

it("shows short task and epic labels on links in the original prompt and later user replies", () => {
  const id = "01946e85-0c00-7b12-9abc-0123456789ab";
  const reference = `bottleneck-task#${id}`;
  const epicReference = `bottleneck-epic#${id}`;
  const html = renderToStaticMarkup(
    createElement(ReferenceNavigation, {
      value: () => {},
      children: timeline({
        turns: [
          turn("original", [
            event("reply", "user.message", {
              runId: null,
              message: `Following up on ${reference}.`,
            }),
          ]),
        ],
        prompt: `See ${reference}, with bare ID ${id}. Part of ${epicReference}.`,
      }),
    }),
  );
  const link = `title="Open task ${reference}">Task 813355</button>`;
  expect(html).toContain("See <button");
  expect(html).toContain(`${link}, with bare ID ${id}.`);
  expect(html).toContain(`${link}.</p>`);
  expect(html).toContain(`title="Open epic ${epicReference}">Epic 813355</button>.`);
  expect(html.match(/<button\b/g)).toHaveLength(3);
});

it("offers a fork under a response, with the message it answers", () => {
  const response = event("exit", "run.exited", { message: "All done." });
  const forkFrom = vi.fn((candidate: Event) => (candidate === response ? () => {} : undefined));
  const turns = [turn("original", [], [event("status", "agent.status"), response])];
  const html = render({ turns, forkFrom });
  expect(html).toMatch(/All done\..*aria-label="Fork as a new task"/);
  expect(html.match(/Fork as a new task"/g)).toHaveLength(2);
  expect(forkFrom).toHaveBeenCalledWith(response, "Original prompt");
  expect(render({ turns })).not.toContain("Fork as a new task");
});

it("offers to copy each response, but not other activity", () => {
  const events = [
    event("status", "agent.status", { message: "Working" }),
    event("message", "agent.message", { message: "Halfway." }),
    event("exit", "run.exited", { runId: "other", message: "All done." }),
  ];
  const html = render({ turns: [turn("original", [], events)] });
  expect(html.match(/aria-label="Copy response"/g)).toHaveLength(2);
});

it("links to side questions without showing their answers or follow-ups", () => {
  const response = event("exit", "run.exited", { message: "All done." });
  const sideChats = {
    askAbout: (candidate: Event) => (candidate === response ? () => {} : undefined),
    open: () => {},
    status: () => "Answering…",
  };
  const events = [
    response,
    event("first", "side.question", { runId: null, message: "Why SQLite?" }),
    event("answer", "side.answer", { runId: null, message: "It is built in." }),
    event("next", "side.question", {
      runId: null,
      message: "Since when?",
      data: { chatId: "first" },
    }),
  ];
  const html = render({ turns: [turn("original", [], events)], sideChats });
  expect(html).toMatch(/All done\..*aria-label="Ask a side question"/);
  expect(html).toMatch(/Why SQLite\?.*Answering…/);
  expect(html).not.toContain("It is built in.");
  expect(html).not.toContain("Since when?");
});
