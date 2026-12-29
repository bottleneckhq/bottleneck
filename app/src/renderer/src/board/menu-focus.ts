import type { KeyboardEvent } from "react";

/** Handles the keys every context menu shares: arrows, Home and End, and Escape or Tab to close. */
export function handleMenuKeys(event: KeyboardEvent<HTMLElement>, close: () => void): void {
  if (event.nativeEvent.isComposing) return;
  if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    close();
    return;
  }
  const items = [...event.currentTarget.querySelectorAll("button")];
  const index = items.findIndex((item) => item === document.activeElement);
  const next = {
    ArrowDown: (index + 1) % items.length,
    ArrowUp: (index - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  items[next]?.focus({ preventScroll: true });
}
