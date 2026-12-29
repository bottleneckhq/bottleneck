import type { Event } from "#schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { TaskActivityTimeline } from "./TaskActivityTimeline";
import { ReferenceNavigation } from "./TaskReferences";

it("shows the finish time inline and omits timestamps on individual events", () => {
  const finishedAt = new Date(2026, 11, 20, 21, 44);
  const exit: Event = {
    id: "exit",
    taskId: "task",
    runId: "run",
    deviceId: "device",
    kind: "run.exited",
    message: null,
    data: {},
    createdAt: finishedAt.getTime() + 100,
    updatedAt: finishedAt.getTime() + 100,
    deletedAt: null,
  };
  const html = renderToStaticMarkup(
    createElement(TaskActivityTimeline, {
      rows: [
        {
          type: "work",
          exit,
          finishedAt: finishedAt.getTime(),
          durationMs: 139_000,
          steps: [
            {
              type: "commands",
              events: [
                {
                  ...exit,
                  id: "first",
                  kind: "agent.command_started",
                  message: "Running: git status",
                },
                {
                  ...exit,
                  id: "second",
                  kind: "agent.command_started",
                  message: "Running: git diff",
                },
              ],
            },
          ],
        },
        { type: "event", event: exit },
      ],
      originalPrompt: null,
      imagesFor: () => null,
      openFile: () => {},
    }),
  );
  const time = finishedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  expect(html).toContain(
    `<summary>Worked for 2m 19s • <time dateTime="${finishedAt.toISOString()}">${time}</time></summary>`,
  );
  expect(html.match(/<time\b/g)).toHaveLength(1);
  expect(html).toMatch(/<details[^>]*><summary>Ran 2 commands<\/summary>/);
  expect(html).toContain('title="git status">git status</p>');
  expect(html).toContain('title="git diff">git diff</p>');
});

it("shows a live row at the end of the activity only while compacting", () => {
  const render = (compacting: boolean) =>
    renderToStaticMarkup(
      createElement(TaskActivityTimeline, {
        rows: [],
        originalPrompt: "Original prompt",
        imagesFor: () => null,
        openFile: () => {},
        compacting,
      }),
    );
  expect(render(true)).toMatch(/Original prompt.*Context compacting…<\/p><\/li><\/ol>$/);
  expect(render(false)).not.toContain("Context compacting…");
});

it("shows short task and epic labels on links in the original prompt and later user replies", () => {
  const id = "01946e85-0c00-7b12-9abc-0123456789ab";
  const reference = `bottleneck-task#${id}`;
  const epicReference = `bottleneck-epic#${id}`;
  const html = renderToStaticMarkup(
    createElement(ReferenceNavigation, {
      value: () => {},
      children: createElement(TaskActivityTimeline, {
        rows: [
          {
            type: "event",
            event: {
              id: "reply",
              taskId: "task",
              runId: null,
              deviceId: "device",
              kind: "user.message",
              message: `Following up on ${reference}.`,
              data: {},
              createdAt: 0,
              updatedAt: 0,
              deletedAt: null,
            },
          },
        ],
        originalPrompt: `See ${reference}, with bare ID ${id}. Part of ${epicReference}.`,
        imagesFor: () => null,
        openFile: () => {},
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
