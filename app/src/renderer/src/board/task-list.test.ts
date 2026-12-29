import { expect, test } from "vitest";

import { toggleTaskCheckbox } from "./task-list";

test("checks and unchecks one item and keeps the rest of the text", () => {
  const text = "# Plan\r\n\r\n- [ ] One\r\n- [X] Two\r\n* [ ] One\r\n";
  expect(toggleTaskCheckbox(text, 0)).toBe(text.replace("- [ ] One", "- [x] One"));
  expect(toggleTaskCheckbox(text, 1)).toBe(text.replace("[X]", "[ ]"));
  expect(toggleTaskCheckbox(text, 2)).toBe(text.replace("* [ ]", "* [x]"));
});

test("finds nested, numbered, and quoted items", () => {
  const text = "- [ ] a\n  - [ ] b\n\n1. [ ] c\n\n   more\n\n> - [ ] d\n\n- - [ ] e\n";
  ["a", "b", "c", "d", "e"].forEach((name, index) =>
    expect(toggleTaskCheckbox(text, index)).toBe(text.replace(`[ ] ${name}`, `[x] ${name}`)),
  );
});

test("skips text that only looks like a checkbox", () => {
  const text =
    '```\n- [ ] code\n```\n\n[ ] prose\n\n<input type="checkbox">\n\n- item\n\n      - [ ] code\n\n- [ ] real\n';
  expect(toggleTaskCheckbox(text, 0)).toBe(text.replace("[ ] real", "[x] real"));
  expect(toggleTaskCheckbox(text, 1)).toBeNull();
  expect(toggleTaskCheckbox("", 0)).toBeNull();
});
