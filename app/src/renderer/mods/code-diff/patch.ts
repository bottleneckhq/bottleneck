import type { DiffComment, DiffLine } from "#api";

/** Read line numbers from each hunk, then advance the side present on each line. */
export function parsePatch(patch: string) {
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let before = 0;
  let after = 0;
  let inHunk = false;
  return lines.map((text) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      inHunk = true;
      return { kind: "hunk", text };
    }
    const sign = text[0];
    if (!inHunk || sign === undefined || ![" ", "+", "-"].includes(sign))
      return { kind: "metadata", text };
    return {
      kind: sign === "+" ? "added" : sign === "-" ? "removed" : "context",
      before: sign === "+" ? "" : String(before++),
      after: sign === "-" ? "" : String(after++),
      sign,
      text: text.slice(1),
    };
  });
}

export type PatchLine = ReturnType<typeof parsePatch>[number];

/** Unchanged lines a patch leaves out, between two blocks or at either end of the file. */
export interface Gap {
  /** The first hidden line's number in the new version. */
  start: number;
  /** How many lines are hidden; null after the last block until the whole file is read. */
  count: number | null;
  position: "start" | "middle" | "end";
  /** What Git says the next block is in, such as a function. */
  scope: string;
}

/** Lines of context around each change in `tasks.diff`. Fewer after one means the file ended. */
const contextLines = 3;

/** The line before each part of a patch that combines separate runs of commits. */
const runLabel = /^Commits? [0-9a-f]{8}\b/;

/** Splits a patch into its lines and the gaps that can be expanded, in order. */
export function splitPatch(lines: PatchLine[]): (PatchLine | Gap)[] {
  // Each run numbers the lines of its own version of the file, so no one version fills the gaps.
  if (lines[0]?.kind === "metadata" && runLabel.test(lines[0].text)) return lines;
  const parts: (PatchLine | Gap)[] = [];
  let before = 1;
  let after = 1;
  let trailing = 0;
  for (const line of lines) {
    if (line.kind === "hunk") {
      const [, oldStart, newStart, scope = ""] =
        /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)/s.exec(line.text)!;
      const count = Number(newStart) - after;
      // Both versions skip the same lines, except where a file is added, deleted, or replaced.
      const unchanged = Number(oldStart) - before === count;
      if (unchanged && count > 0)
        parts.push({ start: after, count, position: after === 1 ? "start" : "middle", scope });
      before = Number(oldStart);
      after = Number(newStart);
      trailing = 0;
      if (unchanged && count >= 0) continue;
    } else if (line.sign === undefined) {
      // "No newline at end of file" follows the last line.
      trailing = 0;
    } else {
      if (line.sign !== "+") before++;
      if (line.sign !== "-") after++;
      trailing = line.kind === "context" ? trailing + 1 : 0;
    }
    parts.push(line);
  }
  if (trailing >= contextLines)
    parts.push({ start: after, count: null, position: "end", scope: "" });
  return parts;
}

/**
 * The file's unchanged lines by their number in the new version, or null when `full` no longer
 * has the same changes as the patch on screen.
 */
export function unchangedLines(shown: PatchLine[], full: PatchLine[]) {
  const changes = (lines: PatchLine[]) =>
    JSON.stringify(lines.filter(({ kind }) => kind === "added" || kind === "removed"));
  if (changes(shown) !== changes(full)) return null;
  return new Map(
    full.filter(({ kind }) => kind === "context").map((line) => [Number(line.after), line]),
  );
}

/** Longer lines are cut in a comment's excerpt, so that any single line can be commented on. */
const excerptLineLength = 1_000;

/** A line as a comment quotes it, after its " ", "+", or "-". */
export function excerptLine(line: PatchLine): string {
  const text = `${line.sign}${line.text}`;
  return text.length > excerptLineLength ? `${text.slice(0, excerptLineLength - 1)}…` : text;
}

/** Which version of the file a line's number is from. Only removed lines need the old one. */
export function lineNumber(line: PatchLine): DiffLine {
  return line.sign === "-"
    ? { side: "old", line: Number(line.before) }
    : { side: "new", line: Number(line.after) };
}

/**
 * Finds the lines a comment quotes, which can have moved since it was written. Of several
 * copies, takes the one nearest to where it was. Null entries separate lines that aren't adjacent.
 */
export function findExcerpt(
  lines: (PatchLine | null)[],
  { excerpt, start }: Pick<DiffComment, "excerpt" | "start">,
): { first: number; last: number } | null {
  const quoted = excerpt.split("\n");
  let found: { first: number; last: number } | null = null;
  let nearest = Infinity;
  for (let first = 0; first + quoted.length <= lines.length; first++) {
    const matches = quoted.every((text, index) => {
      const line = lines[first + index];
      return line && excerptLine(line) === text;
    });
    if (!matches) continue;
    const distance = Math.abs(lineNumber(lines[first]!).line - start.line);
    if (distance >= nearest) continue;
    nearest = distance;
    found = { first, last: first + quoted.length - 1 };
  }
  return found;
}
