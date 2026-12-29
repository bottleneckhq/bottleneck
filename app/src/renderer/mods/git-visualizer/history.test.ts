import { expect, test } from "vitest";

import { historyCommand, parseHistory } from "./history";

test("reads NUL-terminated Git commits after shell output and preserves names and merge parents", () => {
  const id = "a".repeat(64);
  const parent = "b".repeat(64);
  const other = "c".repeat(64);
  const record = (...fields: string[]) => `\x1e${fields.join("\x1f")}\0`;
  const output =
    "shell greeting\r\n" +
    record(
      id,
      `${parent} ${other}`,
      "5",
      "HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1",
      "Zoë",
      "<update> résumé",
    ) +
    record(parent, "", "1", "", "Zoë", "Root");
  expect(parseHistory(output)).toEqual([
    {
      id,
      parents: [parent, other],
      date: new Date(5000),
      refs: ["main", "origin/main", "v1"],
      author: "Zoë",
      subject: "<update> résumé",
    },
    { id: parent, parents: [], date: new Date(1000), refs: [], author: "Zoë", subject: "Root" },
  ]);
  expect(parseHistory("shell greeting\r\n")).toEqual([]);
  expect(() => parseHistory(output.slice(0, -1))).toThrow("incomplete");
});

test("requests a lookahead commit and overlaps the previous page on older reads", () => {
  expect(historyCommand(0, "all")).toContain("--max-count=101 --skip=0");
  expect(historyCommand(100, "current")).toContain("--max-count=102 --skip=99");
});

test.each([
  ["current", "log --topo-order"],
  ["local", "log --branches --topo-order"],
  ["all", "log --all --topo-order"],
] as const)("uses the %s revision scope for every history page", (view, gitArgs) => {
  expect(historyCommand(0, view)).toContain(gitArgs);
  expect(historyCommand(100, view)).toContain(gitArgs);
});
