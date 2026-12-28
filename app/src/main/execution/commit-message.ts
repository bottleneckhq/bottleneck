import type { Task } from "#schema";

import { commitMessageLimit } from "../../shared/worktrees.js";

const subjectLength = 72;

const commitLine = "When you finish, end your final reply with one line: `Commit: <subject>`.";
const subjectStyle = `in the imperative, in at most ${subjectLength} characters.`;

/** Added to a worktree task's prompt, so its own agent names the merge without another model call. */
export const commitInstruction = `${commitLine} Describe the complete set of task changes that would land if merged now, ${subjectStyle} Omit the line if the task has changed no files.`;

/** Used instead once a task has merged. Its agent remembers that work, but it has its own commit. */
export const nextCommitInstruction = `${commitLine} Earlier changes from this task were already merged. Do not describe the whole task again or reuse an earlier subject. Describe the complete set of task changes that would land if merged now, ${subjectStyle} Omit the line if no files have changed since then.`;

/** A folder the agent knows by its original path, and the task's own copy of it. */
export interface FolderCopy {
  from: string;
  to: string;
}

/** Added before it when a task has several worktrees, since instructions can name either path. */
export const folderCopiesInstruction = (copies: readonly FolderCopy[]) =>
  [
    "This task has its own copies of these folders. Work only in the copies, even where instructions or files name the original paths:",
    ...copies.map(({ from, to }) => `- ${from} → ${to}`),
  ].join("\n");

/** Removes Markdown code or bold marks that wrap the whole text. */
function unwrap(text: string): string {
  for (const mark of ["**", "`"]) {
    const inner = text.slice(mark.length, -mark.length);
    if (inner && text === `${mark}${inner}${mark}` && !inner.includes(mark)) return inner.trim();
  }
  return text;
}

/** One line, as Git shows it in a log. */
export function cleanCommitMessage(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, commitMessageLimit).trim();
}

/** Separates the line `commitInstruction` asks for from the rest of an agent's reply. */
export function splitCommitMessage(reply: string): { text: string; commitMessage: string | null } {
  const trimmed = reply.trimEnd();
  const start = trimmed.lastIndexOf("\n") + 1;
  const line = unwrap(trimmed.slice(start).trim());
  const subject = /^(?:\*\*Commit:\*\*|\*\*Commit\*\*:|Commit:)\s*(.+)$/.exec(line)?.[1];
  const commitMessage = subject ? cleanCommitMessage(unwrap(subject)) : "";
  if (!commitMessage) return { text: reply, commitMessage: null };
  return { text: trimmed.slice(0, start).trimEnd() || reply, commitMessage };
}

const opener =
  /^(?:please|let['’]?s|(?:can|could) (?:you|we)|(?:we|you|i) (?:need|want|should)(?: to)?|(?:i|we)(?:['’]d| would) like(?: to)?)[\s,]+/i;

/** Names a merge from the user's prompt, for when the agent did not. */
export function fallbackCommitMessage({ title, body }: Pick<Task, "title" | "body">): string {
  // New task titles are the prompt's first line, cut off with "..." when it is long.
  const firstLine = body.trim().split(/\r?\n/)[0]?.trim() ?? "";
  const cutOff = title.endsWith("...") && firstLine.startsWith(title.slice(0, -3));
  const line = cleanCommitMessage(cutOff ? firstLine : title);
  // A capital after the space keeps "e.g. this" together.
  const sentence = line.split(/(?<=[.!?])\s+(?=\p{Lu})/u)[0] ?? line;
  let subject = sentence;
  while (opener.test(subject)) subject = subject.replace(opener, "");
  subject = subject.replace(/(?<!\.)\.$/, "");
  subject = subject.charAt(0).toUpperCase() + subject.slice(1);
  if (subject.length <= subjectLength) return subject || line;
  const words = subject.slice(0, subjectLength).replace(/\s+\S*$/, "");
  return `${words.slice(0, subjectLength - 1).replace(/[\s,;:(–—-]+$/, "")}…`;
}
