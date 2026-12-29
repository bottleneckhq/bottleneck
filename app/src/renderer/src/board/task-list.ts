import { Marked } from "marked";

/** Marks checkboxes written as `- [ ]`, to tell them from any in raw HTML. */
export const taskCheckbox = "data-task-checkbox";

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    checkbox: ({ checked }) =>
      `<input ${taskCheckbox}="${checked}"${checked ? " checked" : ""} disabled type="checkbox"> `,
  },
});

export function markdownToHtml(text: string): string {
  return marked.parse(text, { async: false });
}

function checkboxStates(text: string): boolean[] {
  const inputs = markdownToHtml(text).matchAll(/<input data-task-checkbox="(true|false)"/g);
  return Array.from(inputs, ([, checked]) => checked === "true");
}

/**
 * Flips the checkbox at `index`, counting in the order they render, and leaves the rest of the
 * text as typed. Returns null if there is no such checkbox.
 *
 * Marked doesn't report where a checkbox is in the source, and text that looks like one may be
 * code. So this tries each lookalike until one flips the wanted checkbox and no other.
 */
export function toggleTaskCheckbox(text: string, index: number): string | null {
  const before = checkboxStates(text);
  if (index < 0 || index >= before.length) return null;
  const wanted = before.map((checked, at) => (at === index ? !checked : checked)).join();
  // List and quote markers can share a line, as in `> - [ ] Task`.
  for (const match of text.matchAll(/^(?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*\[([ xX])\]/gm)) {
    const at = match.index + match[0].length - 2;
    const next = text.slice(0, at) + (match[1] === " " ? "x" : " ") + text.slice(at + 1);
    if (checkboxStates(next).join() === wanted) return next;
  }
  return null;
}
