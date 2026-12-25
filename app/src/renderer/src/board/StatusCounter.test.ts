import type { Task } from "#schema";
import { createElement } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

import { StatusCounter } from "./StatusCounter";

const state = vi.hoisted(() => ({ openedAt: null as number | null }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: () => [state.openedAt, vi.fn()],
}));

const now = 10 * 60_000;
const task = (id: string, status: Task["status"], updatedAt: number, projectId = "app") =>
  ({ id, title: `Task ${id}`, status, updatedAt, createdAt: 0, projectId }) as Task;

function render(tasks: Task[]) {
  return renderToStaticMarkup(
    createElement(StatusCounter, {
      statuses: ["needs_input", "pending_approval"],
      tasks,
      projects: [{ id: "app", name: "App" }] as never,
      describe: (count) => `${count} waiting`,
      icon: null,
      onSelect: vi.fn(),
    }),
  );
}

beforeEach(() => {
  state.openedAt = null;
});

test("shows nothing without a task in its statuses", () => {
  expect(render([task("a", "working", 0)])).toBe("");
});

test("counts its statuses and lists the tasks only once open", () => {
  const tasks = [task("a", "needs_input", 0), task("b", "pending_approval", 0)];
  const closed = render(tasks);
  expect(closed).toContain('aria-label="2 waiting"');
  expect(closed).not.toContain("Task a");
  state.openedAt = now;
  expect(render(tasks)).toContain("Task a");
});

test("groups tasks by status in the given order, newest first", () => {
  state.openedAt = now;
  const html = render([
    task("review", "pending_approval", now),
    task("older", "needs_input", now - 5 * 60_000),
    { ...task("newer", "needs_input", now - 60_000), needsInputReason: "permission" },
    task("elsewhere", "done", now),
  ]);
  const order = ["Needs input", "Task newer", "Task older", "Review", "Task review"];
  const positions = order.map((text) => html.indexOf(`>${text}<`));
  expect(positions).not.toContain(-1);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(html).toContain("App · Permission");
  expect(html).toContain("5m ago");
  expect(html).not.toContain("Task elsewhere");
});
