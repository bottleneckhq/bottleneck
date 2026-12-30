import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { ToastHost } from "./ToastHost";
import type { Toast } from "./use-toasts";

const render = (toast: Omit<Toast, "id">) =>
  renderToStaticMarkup(
    createElement(ToastHost, {
      toasts: [{ ...toast, id: "toast" }],
      announcement: undefined,
      durationMs: 5_000,
      canOpenTask: (id) => id === "open",
      onOpenTask: () => true,
      onOpenTaskInTab: async () => true,
      onDismiss: () => {},
    }),
  );
const buttons = (html: string) => html.match(/<button/g)?.length;

it("offers to open the task only when a toast has one on the board", () => {
  expect(buttons(render({ message: "Moved to Done", taskId: "open" }))).toBe(2);
  expect(buttons(render({ message: "Archived", taskId: "archived" }))).toBe(1);
  expect(buttons(render({ message: "2 tasks queued" }))).toBe(1);
});
