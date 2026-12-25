import type { TaskNotice } from "./execution/store.js";

const maxTitleLength = 80;

/** The slice of Electron's Notification the notifier uses, so tests need no desktop. */
export interface DesktopNotification {
  onClick(listener: () => void): void;
  onClose(listener: () => void): void;
  /** The system refused to show it, e.g. notifications are off for the app. */
  onFailed(listener: (error: string) => void): void;
  show(): void;
}

const needsInputText = {
  auth: "Needs sign-in",
  permission: "Needs permission",
  budget: "Needs a budget decision",
  question: "Needs input",
} as const;

export function noticeText(notice: TaskNotice): { title: string; body: string } {
  const title =
    notice.taskTitle.length > maxTitleLength
      ? `${notice.taskTitle.slice(0, maxTitleLength - 1).trimEnd()}…`
      : notice.taskTitle;
  const status =
    notice.kind === "completed" ? "Ready for review" : needsInputText[notice.reason ?? "question"];
  return { title, body: notice.projectName ? `${notice.projectName} · ${status}` : status };
}

export function createTaskNotifier(options: {
  isSupported: () => boolean;
  create: (text: { title: string; body: string }) => DesktopNotification;
  focusWindow: () => void;
  report?: (message: string) => void;
}) {
  const report = options.report ?? console.error;
  // The system drops a toast whose object was garbage-collected, so keep each until it's gone.
  const live = new Set<DesktopNotification>();
  return (notice: TaskNotice): void => {
    if (!options.isSupported()) {
      report("Desktop notifications are not supported on this system.");
      return;
    }
    const notification = options.create(noticeText(notice));
    live.add(notification);
    notification.onClick(() => {
      live.delete(notification);
      options.focusWindow();
    });
    notification.onClose(() => live.delete(notification));
    notification.onFailed((error) => {
      live.delete(notification);
      report(`Could not show a task notification: ${error}`);
    });
    notification.show();
  };
}
