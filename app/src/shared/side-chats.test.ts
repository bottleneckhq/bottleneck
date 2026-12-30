import { expect, test } from "vitest";

import { sideQuestion } from "./side-chats.js";

test.each([
  ["/btw why SQLite?", "why SQLite?"],
  ["  /BTW\nfirst line\nsecond", "first line\nsecond"],
  ["/side what changed?", "what changed?"],
  ["/btw", ""],
  ["/btw  ", ""],
  ["/btwhy not", null],
  ["and /btw why?", null],
  ["btw, why?", null],
])("%j asks %j", (reply, question) => {
  expect(sideQuestion(reply)).toBe(question);
});
