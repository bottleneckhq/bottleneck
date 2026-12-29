import { expect, test } from "vitest";

import { noCards, selectCard, type CardSelection } from "./card-selection";

const order = ["a", "b", "c", "d", "e"];
const range = { range: true, toggle: false };
const toggle = { range: false, toggle: true };
const addRange = { range: true, toggle: true };
const ids = (selection: CardSelection) => [...selection.ids].sort().join("");

test("Cmd+click selects and deselects single cards", () => {
  const one = selectCard(noCards, order, "a", toggle);
  const two = selectCard(one, order, "d", toggle);
  expect(ids(two)).toBe("ad");
  expect(ids(selectCard(two, order, "a", toggle))).toBe("d");
  expect(ids(selectCard(one, order, "a", toggle))).toBe("");
});

test("Shift+click selects the range from the last card clicked, in either direction", () => {
  const start = selectCard(noCards, order, "c", toggle);
  const down = selectCard(start, order, "e", range);
  expect(ids(down)).toBe("cde");
  expect(ids(selectCard(down, order, "a", range))).toBe("abc");
});

test("Shift+click selects one card when there is nowhere to start a range", () => {
  const first = selectCard(noCards, order, "b", range);
  expect(ids(first)).toBe("b");
  expect(ids(selectCard(first, order, "d", range))).toBe("bcd");
  expect(ids(selectCard({ ids: new Set(), anchor: "gone" }, order, "d", range))).toBe("d");
});

test("Cmd+Shift+click adds a range to the selection", () => {
  const start = selectCard(selectCard(noCards, order, "a", toggle), order, "c", toggle);
  expect(ids(selectCard(start, order, "d", addRange))).toBe("acd");
});
