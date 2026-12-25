import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { JournalDialog } from "./JournalDialog";

const modal = vi.hoisted(() => ({ children: null as unknown }));
vi.mock("./Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => {
    modal.children = children;
    return children;
  },
}));

const props = { text: "", onTextChange: vi.fn(), onClose: vi.fn() };

it("says where the note goes and which keys save, add a line, discard, and open it", () => {
  const html = renderToStaticMarkup(createElement(JournalDialog, props));
  const hintId = /<textarea[^>]*aria-describedby="([^"]+)"/.exec(html)?.[1];
  expect(hintId).toBeTruthy();
  const hint = html.slice(html.indexOf(`id="${hintId}"`));
  expect(hint).toContain("Saves to your journal");
  expect(hint).toContain("<kbd>⌘↵</kbd> save");
  expect(hint).toContain("<kbd>↵</kbd> new line");
  expect(hint).toContain("<kbd>esc</kbd> discard");
  expect(hint).toContain("<kbd>⌘J</kbd> open journal");
});

it.each([
  ["⌘↵", { metaKey: true }, true],
  ["Ctrl+Enter", { ctrlKey: true }, true],
  ["↵", {}, false],
  ["⇧↵", { shiftKey: true }, false],
  ["⌘↵ while composing", { metaKey: true, isComposing: true }, false],
])("handles %s (%o, saves: %s)", (_name, init, saves) => {
  renderToStaticMarkup(createElement(JournalDialog, props));
  const input = (modal.children as ReactNode[]).find(
    (child): child is ReactElement<{ onKeyDown: (event: unknown) => void }> =>
      isValidElement(child) && child.type === "textarea",
  );
  const event = { key: "Enter", ...init, nativeEvent: init, preventDefault: vi.fn() };
  input!.props.onKeyDown(event);
  expect(event.preventDefault).toHaveBeenCalledTimes(saves ? 1 : 0);
});
