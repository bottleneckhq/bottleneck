import { expect, test } from "vitest";

import { draggedHeight, heightAfterKey } from "./reply-size";

test("dragging up grows the reply box and dragging down shrinks it to one line", () => {
  expect(draggedHeight(100, -40, 17.4)).toBe(140);
  expect(draggedHeight(100, 40, 17.4)).toBe(60);
  expect(draggedHeight(100, 400, 17.4)).toBe(17);
});

test("arrow keys resize by a line and Enter returns to automatic height", () => {
  expect(heightAfterKey("ArrowUp", 100, 17)).toBe(117);
  expect(heightAfterKey("ArrowDown", 100, 17)).toBe(83);
  expect(heightAfterKey("ArrowDown", 17, 17)).toBe(17);
  expect(heightAfterKey("Enter", 100, 17)).toBeNull();
  expect(heightAfterKey("a", 100, 17)).toBeUndefined();
});
