import { expect, test } from "vitest";

import { keepListed, noSelection, select } from "./selection";

const history = ["e", "d", "c", "b", "a"];
const plain = { range: false, toggle: false };
const range = { range: true, toggle: false };
const toggle = { range: false, toggle: true };
const ids = (selection: { ids: ReadonlySet<string> }) => [...selection.ids].sort().join("");

test("Shift+click selects from the last plain click, in either direction", () => {
  const start = select(noSelection, history, "c", plain);
  const down = select(start, history, "a", range);
  expect(ids(down)).toBe("abc");
  // The range pivots on the same commit instead of growing.
  expect(ids(select(down, history, "d", range))).toBe("cd");
  expect(ids(select(down, history, "e", plain))).toBe("e");
  expect(ids(select(noSelection, history, "b", range))).toBe("b");
});

test("Cmd/Ctrl+click adds and removes commits but keeps the last one", () => {
  const one = select(noSelection, history, "e", toggle);
  const two = select(one, history, "b", toggle);
  expect(ids(two)).toBe("be");
  expect(ids(select(two, history, "a", { range: true, toggle: true }))).toBe("abe");
  const back = select(two, history, "e", toggle);
  expect(ids(back)).toBe("b");
  expect(ids(select(back, history, "b", toggle))).toBe("b");
});

test("a refresh drops commits that are gone", () => {
  const selection = select(select(noSelection, history, "e", plain), history, "c", range);
  expect(keepListed(selection, ["d", "c"])).toEqual({ ids: new Set(["d", "c"]), anchor: null });
});
