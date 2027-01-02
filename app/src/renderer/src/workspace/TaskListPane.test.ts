import { uuidv7, type Task } from "#schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { TaskListPane } from "./TaskListPane";

const task: Task = {
  id: uuidv7(),
  projectId: uuidv7(),
  deviceId: uuidv7(),
  createdAt: 1,
  updatedAt: 2,
  deletedAt: null,
  title: "Older draft",
  body: "Prompt",
  status: "draft",
  needsInputReason: null,
  provider: null,
  model: null,
  effortLevel: null,
  tags: [],
};

function render(tasks: Task[]) {
  return renderToStaticMarkup(
    createElement(TaskListPane, {
      board: {
        tasks,
        epics: [],
        projects: [],
        runningTaskIds: new Set<string>(),
        cliTaskIds: new Set<string>(),
        activityPreviews: new Map(),
        waitingFor: new Map(),
        cardWorkspaces: new Map(),
      },
      onOpenTask: vi.fn(),
      onOpenEpic: vi.fn(),
    }),
  );
}

test("orders cards across statuses by last update without mutating shared tasks", () => {
  const done = {
    ...task,
    id: uuidv7(),
    title: "Recently finished",
    updatedAt: 4,
    status: "done",
  } satisfies Task;
  const draft = { ...task, id: uuidv7(), title: "Newer draft", createdAt: 3, updatedAt: 3 };
  const tasks = [task, done, draft];
  expect(
    [...render(tasks).matchAll(/title="([^"]+)">\1<\/span>/g)].map(([, title]) => title),
  ).toEqual([done.title, draft.title, task.title]);
  expect(tasks).toEqual([task, done, draft]);
});
