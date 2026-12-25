import { expect, test, vi } from "vitest";

import type { TaskNotice } from "./execution/store.js";
import { createTaskNotifier, noticeText, type DesktopNotification } from "./notifications.js";

const completed: TaskNotice = {
  kind: "completed",
  taskTitle: "Fix login",
  projectName: "Bottleneck",
  reason: null,
};

test("completed tasks name the task and project", () => {
  expect(noticeText(completed)).toEqual({
    title: "Fix login",
    body: "Bottleneck · Ready for review",
  });
});

test.each([
  ["auth", "Needs sign-in"],
  ["permission", "Needs permission"],
  ["budget", "Needs a budget decision"],
  ["question", "Needs input"],
  [null, "Needs input"],
] as const)("tasks that need input for %s say so", (reason, status) => {
  expect(noticeText({ ...completed, kind: "needs_input", reason }).body).toBe(
    `Bottleneck · ${status}`,
  );
});

test("a missing project is left out and long titles are shortened", () => {
  const title = "x".repeat(200);
  const text = noticeText({ ...completed, taskTitle: title, projectName: null });
  expect(text.body).toBe("Ready for review");
  expect(text.title).toHaveLength(80);
  expect(text.title.endsWith("…")).toBe(true);
});

function fakeDesktop(supported = true) {
  type Listeners = { click?: () => void; close?: () => void; failed?: (error: string) => void };
  const shown: { listeners: Listeners; show: () => void }[] = [];
  const create = vi.fn((): DesktopNotification => {
    const listeners: Listeners = {};
    const show = vi.fn();
    shown.push({ listeners, show });
    return {
      onClick: (listener) => (listeners.click = listener),
      onClose: (listener) => (listeners.close = listener),
      onFailed: (listener) => (listeners.failed = listener),
      show,
    };
  });
  const focusWindow = vi.fn();
  const report = vi.fn();
  const notify = createTaskNotifier({ isSupported: () => supported, create, focusWindow, report });
  return { notify, create, focusWindow, report, shown };
}

test("shows the notification and focuses the window when it is clicked", () => {
  const f = fakeDesktop();
  f.notify(completed);
  expect(f.create).toHaveBeenCalledWith({
    title: "Fix login",
    body: "Bottleneck · Ready for review",
  });
  expect(f.shown[0]!.show).toHaveBeenCalledTimes(1);
  expect(f.focusWindow).not.toHaveBeenCalled();
  f.shown[0]!.listeners.click!();
  expect(f.focusWindow).toHaveBeenCalledTimes(1);
});

test("does nothing where the system can't show notifications", () => {
  const f = fakeDesktop(false);
  f.notify(completed);
  expect(f.create).not.toHaveBeenCalled();
  expect(f.report).toHaveBeenCalledWith(expect.stringContaining("not supported"));
});

test("reports when the system refuses to show a notification", () => {
  const f = fakeDesktop();
  f.notify(completed);
  f.shown[0]!.listeners.failed!("permission denied");
  expect(f.report).toHaveBeenCalledWith(expect.stringContaining("permission denied"));
});
