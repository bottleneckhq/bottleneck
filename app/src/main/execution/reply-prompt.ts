import { citationSchema, diffCommentSchema, type Citation, type DiffComment } from "#api";
import { z } from "zod";

const replyDataSchema = z.object({ comments: z.array(diffCommentSchema) });

const citedDataSchema = z.object({ citations: z.array(citationSchema) });

/** The diff comments in an event's stored data. */
export function replyComments(data: unknown): DiffComment[] {
  const result = replyDataSchema.safeParse(JSON.parse(String(data ?? "{}")));
  return result.success ? result.data.comments : [];
}

/** The cited passages in an event's stored data. */
export function replyCitations(data: unknown): Citation[] {
  const result = citedDataSchema.safeParse(JSON.parse(String(data ?? "{}")));
  return result.success ? result.data.citations : [];
}

/** A message followed by each passage it cites, quoted, then what was said about it. */
export function citedPrompt(message: string, citations: readonly Citation[]): string {
  if (citations.length === 0) return message;
  const entries = citations.map(({ excerpt, comment }) =>
    [excerpt.replace(/^/gm, "> "), comment].filter(Boolean).join("\n\n"),
  );
  return [
    message,
    "I’m citing these passages from earlier replies in this conversation.",
    ...entries,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function lines({ start, end }: DiffComment): string {
  const name = (side: string) => (side === "old" ? "removed line" : "line");
  const from = `${name(start.side)} ${start.line}`;
  if (start.side !== end.side) return `${from} to ${name(end.side)} ${end.line}`;
  return start.line === end.line ? from : `${name(start.side)}s ${start.line}–${end.line}`;
}

function comparison({ compare }: DiffComment): string {
  if (compare.kind === "commit") return ` in commit ${compare.commit.slice(0, 12)}`;
  if (compare.kind === "commits")
    return ` in commits ${compare.commits.map((commit) => commit.slice(0, 12)).join(", ")}`;
  // Its line numbers are that branch's, which may not be the one the agent has checked out.
  if (compare.kind === "branches")
    return ` in branch ${compare.compare}, compared with ${compare.base}`;
  // Its line numbers are the staged version's, which can differ from the file on disk.
  if (compare.kind === "staged") return " in the staged changes";
  return "";
}

/** A reply as its agent reads it: the message, its citations, then each diff comment. */
export function replyPrompt(message: unknown, data: unknown): string {
  const comments = replyComments(data);
  const text = citedPrompt(String(message ?? ""), replyCitations(data));
  if (comments.length === 0) return text;
  const entries = comments.map((comment, index) => {
    const ticks = comment.excerpt.match(/`+/g) ?? [];
    const fence = "`".repeat(Math.max(3, ...ticks.map((run) => run.length + 1)));
    return [
      `${index + 1}. ${comment.path}${comment.directory ? ` in ${comment.directory}` : ""}, ${lines(comment)}${comparison(comment)}`,
      `${fence}diff\n${comment.excerpt}\n${fence}`,
      comment.text,
    ].join("\n");
  });
  return [
    text,
    "My comments on the code changes follow. Each one has the diff lines it is about, as they were when I wrote it, then the comment.",
    ...entries,
  ]
    .filter(Boolean)
    .join("\n\n");
}
