import type { AgentProvider, Event } from "#schema";

import { formatTaskReference } from "../../shared/task-references.js";
import type { Database } from "../db/connection.js";
import { agentName, summaryKind } from "./agent-switch.js";
import { replyPrompt } from "./reply-prompt.js";

/** The most earlier text the bot's fresh session starts with, in characters. About 2,000 tokens. */
export const handoffLimit = 8_000;
/** Keeps one long answer from crowding out the messages around it. */
const messageLimit = 4_000;

/** Marks a reply whose turn starts a new provider session instead of resuming the last one. */
export const freshContext = { freshContext: true };

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // The cut can split a surrogate pair.
  return `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "")}… [cut]`;
}

/**
 * The latest messages before `pending`, for a session that doesn't have them. Tool output is left
 * out: it is most of a long session's context, and the board and files may have changed since.
 */
export function handoffPrompt(
  db: Database,
  taskId: string,
  original: string,
  pending: { afterId: string; messages: string[] },
): string {
  const rows = db
    .prepare(
      `SELECT kind, message, data FROM events WHERE task_id = ? AND deleted_at IS NULL
       AND kind IN ('user.message', 'user.answer', 'agent.message')
       AND NOT (kind = 'user.message' AND run_id IS NULL AND id > ?) ORDER BY id DESC`,
    )
    .all(taskId, pending.afterId);
  const recent: string[] = [];
  let remaining = handoffLimit;
  const add = (speaker: string, text: string) => {
    const entry = `${speaker}: ${clip(text, Math.min(messageLimit, remaining))}`;
    recent.unshift(entry);
    remaining -= entry.length;
  };
  let complete = true;
  for (const row of rows) {
    if (remaining <= 0) {
      complete = false;
      break;
    }
    add(
      row["kind"] === "agent.message" ? "Bot" : "User",
      replyPrompt(row["message"], row["data"]).trim() || "(images only)",
    );
  }
  if (complete && remaining > 0) add("User", original);
  else complete = false;
  return [
    `This is a new session in an ongoing conversation. Its ${complete ? "" : "most recent "}earlier messages are below, without the tool output behind them. Look up anything that may have changed. The new message after them may be about something else; if it depends on a detail you don't have, ask.`,
    `<earlier_messages>\n${recent.join("\n\n")}\n</earlier_messages>`,
    ...pending.messages.filter(Boolean),
  ].join("\n\n");
}

/** The most earlier text a task's next agent gets, in characters. About 3,000 tokens. */
const historyLimit = 12_000;
/** Beside a summary, enough for the latest exchange. */
const exchangeLimit = 4_000;
const fileLimit = 100;

export const continuePrompt = "Continue the task from where it was left.";

/** Asks the agent being replaced for a note to the next one. */
export const summaryPrompt = `Another agent will take over this task from you. It has the original request, your latest messages, and the files, but not the rest of this conversation. Write it a handoff note of up to 1,000 words, in Markdown, covering:

- The goal, and anything the user asked for or ruled out since the original request.
- Decisions made, and why.
- The state of the work: what is done, what is verified, and what is not.
- What was tried and failed, and what you learned that the files don't show.
- The next steps.

Name files, commands, and identifiers exactly. Don't use any tools or change any files. Reply with only the note.`;

interface Message {
  speaker: string;
  text: string;
  /** Whether this is a note by an earlier agent. */
  summary: boolean;
}

/**
 * A task's messages after an event, newest first. A finished turn is only its last reply, which is
 * saved when it exits; one that stopped early has only its progress notes. Messages the next turn
 * sends again are left out. A summary stands in for the turns before it. Yields null where
 * something was left out. The CLI's `tasks --history` lists messages by the same rules.
 */
function* messagesAfter(
  db: Database,
  taskId: string,
  { afterId, untilId = "~", resentAfterId, notFrom, exceptId = "" }: MissedMessages,
): Generator<Message | null> {
  const rows = db
    .prepare(
      `SELECT e.id, e.kind, e.message, e.data, e.run_id, r.provider, r.session_id FROM events e
       LEFT JOIN runs r ON r.id = e.run_id
       WHERE e.task_id = ? AND e.id > ? AND e.id < ? AND e.id <> ? AND e.deleted_at IS NULL
         AND (e.kind IN ('user.message', 'user.answer', '${summaryKind}')
           OR (e.kind = 'agent.message' AND r.exit_reason IS NOT 'completed')
           OR (e.kind = 'run.exited' AND r.exit_reason = 'completed'))
         AND NOT (e.kind = 'user.message' AND e.run_id IS NULL AND e.id > ?)
       ORDER BY e.id DESC`,
    )
    .all(taskId, afterId, untilId, exceptId, resentAfterId);
  let covered: string | null = null;
  for (const row of rows) {
    if (covered !== null) {
      if (String(row["id"]) < covered) return;
      // The message that led to the switch was sent before its summary was written.
      if (row["kind"] !== "user.message" || row["run_id"] !== null) continue;
    }
    if (notFrom && row["session_id"] === notFrom) continue;
    const summary = row["kind"] === summaryKind;
    // The session being continued has its own work, so it needs no summary of it.
    if (summary && notFrom) continue;
    if (summary) {
      const start = db
        .prepare(
          "SELECT MAX(id) AS id FROM events WHERE task_id = ? AND kind = 'run.started' AND id < ? AND deleted_at IS NULL",
        )
        .get(taskId, String(row["id"]));
      covered = String(start?.["id"] ?? "");
      yield null;
      // The newer summary was written from a session that had this one.
      if (exceptId) continue;
    }
    const provider = row["provider"] as AgentProvider | null;
    const fromAgent = row["kind"] === "agent.message" || row["kind"] === "run.exited";
    // Google objects to sending Antigravity's replies to other agents.
    if (fromAgent && provider === "antigravity") {
      yield null;
      continue;
    }
    yield {
      speaker: summary ? "Summary by an earlier agent" : fromAgent ? agentName(provider!) : "User",
      text: replyPrompt(row["message"], row["data"]).trim() || "(images only)",
      summary,
    };
  }
}

interface MissedMessages {
  /** Only messages after this event. */
  afterId: string;
  /** Only messages before this event. Without it, all of them; every ID sorts before "~". */
  untilId?: string;
  /** The user's messages after this event are sent again, so they aren't history. */
  resentAfterId: string;
  /** The session being continued, which already has its own messages. */
  notFrom?: string;
  /** A summary that is shown on its own. */
  exceptId?: string | undefined;
}

/** The newest messages that fit, oldest first, and whether any were cut or left out. */
function recentMessages(
  db: Database,
  taskId: string,
  range: MissedMessages,
  limit: number,
): { text: string; cut: boolean } {
  const recent: string[] = [];
  let remaining = limit;
  let cut = false;
  for (const message of messagesAfter(db, taskId, range)) {
    if (!message) {
      cut = true;
      continue;
    }
    if (remaining <= 0) {
      cut = true;
      break;
    }
    const { speaker, text, summary } = message;
    const allowed = summary ? remaining : Math.min(messageLimit, remaining);
    if (text.length > allowed) cut = true;
    const entry = `${speaker}: ${clip(text, allowed)}`;
    recent.unshift(entry);
    remaining -= entry.length;
  }
  return { text: recent.join("\n\n"), cut };
}

const historyCommand = (taskId: string) =>
  `Some earlier messages were shortened or left out. If you need them, run \`bottleneck tasks ${taskId} --history\`.`;

const interruptedNote = (provider: AgentProvider) =>
  `${agentName(provider)}'s last turn stopped before it finished, so part of that work may already be in the files. Check them first.`;

/** A slash command only works at the start, where it takes the rest as its arguments. */
function withContext(parts: (string | false | null)[], messages: string[]): string {
  const context = parts.filter((part) => typeof part === "string" && part !== "");
  const [first = "", ...rest] = messages;
  return (
    first.trimStart().startsWith("/")
      ? [first, ...context, ...rest]
      : [...context, ...(messages.length > 0 ? messages : [continuePrompt])]
  ).join("\n\n");
}

interface Handoff {
  /** The agent that did the last turn. */
  from: AgentProvider;
  /** Its last turn didn't finish. */
  interrupted: boolean;
  /** The user's messages after this event are in `messages`. */
  resentAfterId: string;
  /** What the user is waiting on, or empty to continue the task. */
  messages: string[];
}

/**
 * Starts a new session on a task that another agent or model worked on. The original request and
 * the new messages are always whole.
 */
export function takeoverPrompt(
  db: Database,
  taskId: string,
  original: string,
  {
    from,
    interrupted,
    resentAfterId,
    messages,
    summary,
    files,
  }: Handoff & { summary: { id: string; message: string } | null; files: readonly string[] },
): string {
  const earlier = recentMessages(
    db,
    taskId,
    { afterId: "", resentAfterId, exceptId: summary?.id },
    summary ? exchangeLimit : historyLimit,
  );
  if (!earlier.text && !summary && files.length === 0 && messages.length === 0) return original;
  const listed = files.slice(0, fileLimit);
  if (files.length > listed.length) listed.push(`and ${files.length - listed.length} more`);
  return withContext(
    [
      `You are taking over a task that ${agentName(from)} worked on. This is a new session: you have what is below, but not the tool output or reasoning behind it. Read the current files before relying on it.`,
      `<original_request>\n${original}\n</original_request>`,
      summary && `<handoff_note>\n${summary.message}\n</handoff_note>`,
      earlier.text && `<earlier_messages>\n${earlier.text}\n</earlier_messages>`,
      listed.length > 0 && `<changed_files>\n${listed.join("\n")}\n</changed_files>`,
      earlier.cut && historyCommand(taskId),
      interrupted && interruptedNote(from),
    ],
    messages,
  );
}

/** Continues an earlier session with only what happened in the task since its last turn. */
export function returnPrompt(
  db: Database,
  taskId: string,
  {
    from,
    interrupted,
    resentAfterId,
    messages,
    sessionId,
    afterId,
  }: Handoff & { sessionId: string; afterId: string },
): string {
  const missed = recentMessages(
    db,
    taskId,
    { afterId, resentAfterId, notFrom: sessionId },
    historyLimit,
  );
  return withContext(
    [
      "You are back on this task. Another session worked on it since your last turn, so files you read before may have changed. Read them again before editing.",
      missed.text && `<missed_messages>\n${missed.text}\n</missed_messages>`,
      missed.cut && historyCommand(taskId),
      interrupted && interruptedNote(from),
    ],
    messages,
  );
}

/**
 * Starts a forked task in a session that doesn't have the conversation it came from. The original
 * request and the response it was forked from are always whole.
 */
export function forkPrompt(
  db: Database,
  {
    taskId,
    conversation,
    original,
    provider,
    response,
    startId,
    message,
  }: {
    /** The task it was forked from. */
    taskId: string;
    /** That task is the conversation with Bot, which agents can't look up. */
    conversation: boolean;
    original: string;
    provider: AgentProvider;
    response: Event;
    /** Where the response's turn started. It doesn't answer messages sent after that. */
    startId: string;
    message: string;
  },
): string {
  const earlier = recentMessages(
    db,
    taskId,
    { afterId: "", untilId: response.id, resentAfterId: startId },
    historyLimit,
  );
  const origin = conversation
    ? "a conversation with Bot, Bottleneck's workspace bot"
    : formatTaskReference(taskId);
  return withContext(
    [
      `This task was forked from ${origin}. This is a new session: you have what is below, but not the tool output or reasoning behind it. Read the current files before relying on it.`,
      `<original_request>\n${original}\n</original_request>`,
      earlier.text && `<earlier_messages>\n${earlier.text}\n</earlier_messages>`,
      `<latest_response>\n${agentName(provider)}: ${response.message ?? ""}\n</latest_response>`,
      earlier.cut && !conversation && historyCommand(taskId),
    ],
    message.trim() ? [message] : [],
  );
}

/** The rules for a side question, before the first one in a session. */
export const sideQuestionNote = `The user has a side question. Answer only that, from what you already know where you can. The main conversation carries on separately in this folder and won't see this exchange, so don't continue its work. If a tool call above has no result or looks interrupted, the main conversation may still be running it. You can read files and run commands that only read, but you can't change anything, and nobody can approve requests. If the answer needs a change, describe it instead. Reply with just the answer, as short as the question allows.`;

/** A side question, never at the start of the prompt where a slash would make it a command. */
export function sideQuestionPrompt(note: string, question: string, quote: string | null): string {
  return [
    note,
    quote && `<selected_text>\n${quote}\n</selected_text>`,
    `<question>\n${question}\n</question>`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The conversation for a side question's session that couldn't be copied from the task's. */
export function sideContext(
  db: Database,
  taskId: string,
  original: string,
  /** The response the question is about, or null for the whole conversation. */
  about: { response: Event; provider: AgentProvider } | null,
  earlier: readonly { question: string; answer: string }[],
): string {
  const recent = recentMessages(
    db,
    taskId,
    // Nothing is sent again after this, so every message counts as history.
    { afterId: "", resentAfterId: "~", ...(about && { untilId: about.response.id }) },
    historyLimit,
  );
  return [
    "You are answering a question about another agent's conversation. You have what is below, but not the tool output or reasoning behind it.",
    `<original_request>\n${original}\n</original_request>`,
    recent.text && `<earlier_messages>\n${recent.text}\n</earlier_messages>`,
    about &&
      `<latest_response>\n${agentName(about.provider)}: ${about.response.message ?? ""}\n</latest_response>`,
    earlier.length > 0 &&
      `<earlier_side_questions>\n${clip(
        earlier.map(({ question, answer }) => `User: ${question}\n\nYou: ${answer}`).join("\n\n"),
        historyLimit,
      )}\n</earlier_side_questions>`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
