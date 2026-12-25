import { expect, test } from "vitest";

import { parsePatch, splitPatch, unchangedLines } from "./patch";

test("renders old and new line numbers across hunks and preserves code whitespace", () => {
  expect(
    parsePatch(
      "@@ -3,2 +5,2 @@\n-old\n+\tnew  \n context\n@@ -10 +12,0 @@\n-tail\n\\ No newline at end of file\n",
    ),
  ).toEqual([
    { kind: "hunk", text: "@@ -3,2 +5,2 @@" },
    { kind: "removed", before: "3", after: "", sign: "-", text: "old" },
    { kind: "added", before: "", after: "5", sign: "+", text: "\tnew  " },
    { kind: "context", before: "4", after: "6", sign: " ", text: "context" },
    { kind: "hunk", text: "@@ -10 +12,0 @@" },
    { kind: "removed", before: "10", after: "", sign: "-", text: "tail" },
    { kind: "metadata", text: "\\ No newline at end of file" },
  ]);
});

const gaps = (patch: string) => splitPatch(parsePatch(patch)).filter((part) => "position" in part);

test("finds the lines hidden before, between, and after blocks", () => {
  const block = (at: number) => ` a\n b\n c\n-old ${at}\n+new ${at}\n d\n e\n f\n`;
  const patch = `@@ -10,7 +10,7 @@ scope\n${block(13)}@@ -40,7 +40,7 @@\n${block(43)}`;
  expect(gaps(patch)).toEqual([
    { start: 1, count: 9, position: "start", scope: "scope" },
    { start: 17, count: 23, position: "middle", scope: "" },
    { start: 47, count: null, position: "end", scope: "" },
  ]);
  // Each gap takes the place of its block's @@ line.
  expect(
    splitPatch(parsePatch(patch)).filter((part) => "kind" in part && part.kind === "hunk"),
  ).toEqual([]);
});

test("offers nothing where a file starts, ends, or exists in only one version", () => {
  expect(gaps("@@ -1,3 +1,4 @@\n+new\n a\n b\n c\n")).toEqual([
    { start: 5, count: null, position: "end", scope: "" },
  ]);
  expect(gaps("@@ -1,3 +1,3 @@\n a\n b\n-c\n+d\n")).toEqual([]);
  expect(gaps("@@ -1,2 +1,4 @@\n+x\n a\n b\n c\n\\ No newline at end of file\n")).toEqual([]);
  expect(gaps("@@ -0,0 +1,2 @@\n+a\n+b\n")).toEqual([]);
  expect(gaps("@@ -1,2 +0,0 @@\n-a\n-b\n")).toEqual([]);
  // A file replaced by another type is a deletion, then a creation.
  expect(gaps("@@ -1,2 +0,0 @@\n-a\n-b\n@@ -0,0 +1 @@\n+link\n")).toEqual([]);
});

test("keeps block headers instead of gaps where a patch combines separate commits", () => {
  const block = "@@ -10,7 +10,7 @@\n a\n b\n c\n-old\n+new\n d\n e\n f\n";
  const lines = parsePatch(`Commit 1a2b3c4d\n${block}Commits 5e6f7a8b to 9c0d1e2f\n${block}`);
  expect(splitPatch(lines)).toEqual(lines);
  expect(lines.filter(({ kind }) => kind === "metadata")).toHaveLength(2);
});

test("expands only while the whole file still has the changes on screen", () => {
  const shown = parsePatch("@@ -2,3 +2,3 @@\n b\n-c\n+C\n d\n");
  const full = "@@ -1,5 +1,5 @@\n a\n b\n-c\n+C\n d\n e\n";
  expect([...unchangedLines(shown, parsePatch(full))!].map(([at, { text }]) => [at, text])).toEqual(
    [
      [1, "a"],
      [2, "b"],
      [4, "d"],
      [5, "e"],
    ],
  );
  expect(unchangedLines(shown, parsePatch(full.replace("+C", "+X")))).toBeNull();
  expect(unchangedLines(shown, parsePatch(full.replace(" a", "+0\n a")))).toBeNull();
});
