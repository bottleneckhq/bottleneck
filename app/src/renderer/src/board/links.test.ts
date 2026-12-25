import { expect, test } from "vitest";

import { linkKind } from "./links";

test.each([
  ["https://github.com/bottleneckhq/bottleneck", "web"],
  ["http://localhost:5173/", "web"],
  ["docs/app-v1/mods.md", "file"],
  ["../README.md", "file"],
  ["AGENTS.md", "file"],
  ["/Users/me/project/server/travel.go:38", "file"],
  ["travel.go:38", "file"],
  ["file:///Users/me/project/README.md", "file"],
  ["C:\\project\\README.md", "file"],
  ["C:/project/README.md", "file"],
  ["https://user:secret@github.com", null],
  ["mailto:someone@example.com", null],
  ["javascript:alert(1)", null],
  ["plugin://chrome@openai-bundled", null],
  ["#section", null],
  ["", null],
] as const)("%s opens as %s", (href, kind) => {
  expect(linkKind(href)).toBe(kind);
});
