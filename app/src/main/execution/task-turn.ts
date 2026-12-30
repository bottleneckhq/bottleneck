import type { AgentProvider, Task } from "#schema";

import type { ResolveTurn } from "../../shared/ipc.js";

import type { Database } from "../db/connection.js";
import { createRunsRepository } from "../repositories/runs.js";
import { isExternal } from "../services/external-runs.js";
import { pendingSwitch, type AgentSwitch } from "./agent-switch.js";
import { readDelegate, type Delegate } from "./delegation.js";
import { forkedRequest, forkSource } from "./fork.js";
import { continuePrompt, handoffPrompt, returnPrompt, takeoverPrompt } from "./handoff.js";
import { replyPrompt } from "./reply-prompt.js";
import { lastOwnStart, lastStart, taskAttachments } from "./turn-events.js";

/**
 * Messages sent since the last turn started. One with a run was typed in a terminal during that
 * turn, so the agent already has it.
 */
export const pendingReplies = (db: Database, taskId: string): string[] =>
  repliesAfter(db, taskId, String(lastStart(db, taskId)?.["id"] ?? ""));

function repliesAfter(db: Database, taskId: string, afterId: string): string[] {
  return db
    .prepare(
      "SELECT message, data FROM events WHERE task_id = ? AND kind = 'user.message' AND run_id IS NULL AND deleted_at IS NULL AND id > ? ORDER BY id",
    )
    .all(taskId, afterId)
    .map((row) => replyPrompt(row["message"], row["data"]));
}

/**
 * How the waiting replies asked their turn to run, when every one of them did. A message the user
 * added makes it an ordinary turn in the task's own session.
 */
function requestedTurn(db: Database, taskId: string): ResolveTurn | null {
  const rows = db
    .prepare(
      "SELECT json_extract(data, '$.turn') AS turn FROM events WHERE task_id = ? AND kind = 'user.message' AND run_id IS NULL AND deleted_at IS NULL AND id > ? ORDER BY id",
    )
    .all(taskId, lastStart(db, taskId)?.["id"] ?? "");
  const last = rows.at(-1)?.["turn"];
  return last && rows.every((row) => row["turn"])
    ? (JSON.parse(String(last)) as ResolveTurn)
    : null;
}

/** Answers a question whose run was paused, so that run's prompt already reached the session. */
export const pausedAnswer = { answersPausedQuestion: true };

function answersPausedQuestion(db: Database, taskId: string): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM events WHERE task_id = ? AND kind = 'user.message' AND deleted_at IS NULL AND id > ? AND json_extract(data, '$.answersPausedQuestion') = 1 LIMIT 1",
      )
      .get(taskId, lastStart(db, taskId)?.["id"] ?? ""),
  );
}

/**
 * The split into draft tasks that the next turn was asked for. One whose turn didn't finish still
 * applies, unless `followUp`: the user has replied since, and may want something else.
 */
export function requestedDelegation(
  db: Database,
  taskId: string,
): { delegate: Delegate; followUp: boolean } | null {
  const start = lastStart(db, taskId);
  const waiting = db
    .prepare(
      "SELECT json_extract(data, '$.delegate') AS delegate FROM events WHERE task_id = ? AND kind = 'user.message' AND run_id IS NULL AND deleted_at IS NULL AND id > ? ORDER BY id DESC",
    )
    .all(taskId, String(start?.["id"] ?? ""));
  const asked = waiting.findIndex((row) => row["delegate"] !== null);
  if (asked !== -1) {
    const delegate = readDelegate(JSON.parse(String(waiting[asked]!["delegate"])));
    return delegate && { delegate, followUp: asked > 0 };
  }
  if (!start) return null;
  const data = JSON.parse(String(start["data"])) as Record<string, unknown>;
  const delegate = readDelegate(data["delegate"]);
  if (!delegate) return null;
  const run = createRunsRepository(db).get(String(start["run_id"]));
  if (run?.exitReason === "completed" && !answersPausedQuestion(db, taskId)) return null;
  // The answer to a question the agent asked about the split goes on with it.
  return { delegate, followUp: waiting.length > 0 && !answersPausedQuestion(db, taskId) };
}

/** Whether a waiting reply asked for a new provider session. */
function wantsFreshContext(db: Database, taskId: string): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM events WHERE task_id = ? AND kind = 'user.message' AND run_id IS NULL AND deleted_at IS NULL AND id > ? AND json_extract(data, '$.freshContext') = 1 LIMIT 1",
      )
      .get(taskId, lastStart(db, taskId)?.["id"] ?? ""),
  );
}

/**
 * The last turn that finished before any that didn't. The user's messages since then still need an
 * answer, although a session may already have some of them.
 */
function lastFinished(db: Database, taskId: string): { startId: string; interrupted: boolean } {
  const starts = db
    .prepare(
      `SELECT e.id, r.exit_reason FROM events e JOIN runs r ON r.id = e.run_id
       WHERE e.task_id = ? AND e.kind = 'run.started' AND e.deleted_at IS NULL ORDER BY e.id DESC`,
    )
    .all(taskId);
  // A turn that ended to ask something did its work; the user's answer is what's new.
  if (answersPausedQuestion(db, taskId))
    return { startId: String(starts[0]?.["id"] ?? ""), interrupted: false };
  const finished = starts.findIndex((start) => start["exit_reason"] === "completed");
  return {
    startId: finished === -1 ? "" : String(starts[finished]!["id"]),
    interrupted: finished !== 0,
  };
}

/** The first turn after a change of model or agent, with the context the user chose. */
export function switchedTurn(
  db: Database,
  task: Task,
  change: AgentSwitch,
  files: readonly string[] = [],
) {
  const { from, context, session, summary } = change;
  const { startId, interrupted } = lastFinished(db, task.id);
  const handoff = {
    from: from.provider,
    interrupted,
    resentAfterId: startId,
    messages: repliesAfter(db, task.id, startId).filter(Boolean),
  };
  if (context === "full" && session) {
    // If its last turn didn't finish, it may not have received that turn's messages.
    const lastTurn = db
      .prepare(
        "SELECT id FROM events WHERE task_id = ? AND run_id = ? AND kind = 'run.started' AND deleted_at IS NULL",
      )
      .get(task.id, session.run.id)?.["id"];
    const before = db
      .prepare(
        "SELECT MAX(id) AS id FROM events WHERE task_id = ? AND kind = 'run.started' AND id < ? AND deleted_at IS NULL",
      )
      .get(task.id, String(lastTurn ?? ""))?.["id"];
    const afterId = String((session.run.exitReason === "completed" ? lastTurn : before) ?? "");
    return {
      prompt: returnPrompt(db, task.id, { ...handoff, sessionId: session.id, afterId }),
      attachmentIds: taskAttachments(db, task.id, {
        original: false,
        afterId: afterId < startId ? afterId : startId,
      }),
      resumeSessionId: session.id,
    };
  }
  return {
    prompt: takeoverPrompt(db, task.id, standalonePrompt(db, task), {
      ...handoff,
      summary: context === "summary" ? summary : null,
      files,
    }),
    attachmentIds: taskAttachments(db, task.id, { original: true, afterId: startId }),
  };
}

export function taskTurnState(
  db: Database,
  taskId: string,
  deviceId: string,
  provider: AgentProvider,
) {
  const runs = createRunsRepository(db);
  const parse = (row: ReturnType<typeof lastStart>) =>
    row ? (JSON.parse(String(row["data"])) as Record<string, unknown>) : {};
  const latest = lastStart(db, taskId);
  const latestRun = latest ? runs.get(String(latest["run_id"])) : null;
  const pending = pendingReplies(db, taskId);
  const answered = answersPausedQuestion(db, taskId);
  /** The last turn didn't finish, or asked something, so this one carries it on. */
  const unfinished =
    answered || (pending.length === 0 && latestRun?.exitReason !== "completed" && latest !== null);
  // After a turn in a separate session, the task returns to its own, unless that turn goes on.
  const own = parse(latest)["separate"] === true && !unfinished ? lastOwnStart(db, taskId) : null;
  const start = own ?? latest;
  const previous = own ? runs.get(String(own["run_id"])) : latestRun;
  const data = parse(start);
  const retry =
    !own &&
    data["continuation"] === true &&
    previous?.exitReason !== "completed" &&
    // A terminal's prompt already reached the session, so a reply doesn't need to repeat it.
    !(previous && isExternal(previous) && pending.length > 0) &&
    !answered;
  const continuation = pending.length > 0 || retry;
  const sessionId =
    previous?.deviceId === deviceId && previous.provider === provider ? previous.sessionId : null;
  const requested = requestedTurn(db, taskId);
  const override =
    requested ?? (answered || retry ? ((data["turn"] as ResolveTurn | undefined) ?? null) : null);
  return {
    data,
    pending,
    retry,
    continuation,
    sessionId,
    previous,
    override,
    /** This reply asks for a new session of its own. */
    startsSeparate: requested?.newSession === true,
    /** The separate run this turn returns from, to the task's own session. */
    returningFrom: own ? latestRun : null,
  };
}

/** The title only labels the card. Tasks started from the CLI with a short prompt keep it there. */
const originalPrompt = (task: Task) => (task.body.trim() ? task.body : task.title);
/** What a session without the task's earlier turns needs first. */
export const standalonePrompt = (db: Database, task: Task) =>
  task.forkedFrom ? forkedRequest(db, task) : originalPrompt(task);

/** A provider session to copy, up to when the response a task was forked from finished. */
export interface SessionFork {
  provider: "claude" | "codex";
  sessionId: string;
  at: number;
}

/** The session a forked task's next turn should copy, or null when it can't or needn't. */
export function pendingFork(db: Database, task: Task, deviceId: string): SessionFork | null {
  const source = forkSource(db, task);
  if (!source || pendingSwitch(db, task, deviceId)) return null;
  const { provider, sessionId } = source.run;
  if (!sessionId || source.run.deviceId !== deviceId) return null;
  if (provider !== "claude" && provider !== "codex") return null;
  if (task.provider !== null && task.provider !== provider) return null;
  const { continuation, sessionId: own } = taskTurnState(db, task.id, deviceId, provider);
  return continuation && own ? null : { provider, sessionId, at: source.response.createdAt };
}

/** Images sent up to the response a task was forked from. */
function forkedImages(db: Database, task: Task): string[] {
  const source = forkSource(db, task);
  if (!source) return [];
  return db
    .prepare(
      `SELECT id FROM artifacts WHERE task_id = ? AND kind = 'attachment' AND deleted_at IS NULL
       AND coalesce(json_extract(data, '$.eventId'), '') < ? ORDER BY id`,
    )
    .all(source.id, source.response.id)
    .map((row) => String(row["id"]));
}

/** `files` are what the task has changed, for an agent that takes it over. */
export function taskTurn(
  db: Database,
  task: Task,
  deviceId: string,
  provider: AgentProvider,
  files: readonly string[] = [],
  /** Where to cut the copy of the session in `pendingFork`. Null sends its messages as text. */
  forkAt: string | null = null,
) {
  const state = taskTurnState(db, task.id, deviceId, provider);
  const { data, pending, retry, continuation, override, startsSeparate, returningFrom } = state;
  const fresh = pending.length > 0 && (startsSeparate || wantsFreshContext(db, task.id));
  const sessionId = continuation && !fresh ? state.sessionId : null;
  // A fresh turn that failed before its session was saved left a prompt that stands on its own.
  const resend = retry && data["fresh"] === true;
  const afterStart = String(lastStart(db, task.id)?.["id"] ?? "");
  const inBotFolder = data["botFolder"] === true;
  // A one-off turn leaves a change of model or agent for the task's next turn.
  const change = override ? null : pendingSwitch(db, task, deviceId);
  const oneOff = override ? { override } : {};
  if (change && !(change.context === "full" && change.session?.latest)) {
    const turn = switchedTurn(db, task, change, files);
    return {
      ...turn,
      continuation: true,
      fresh: !turn.resumeSessionId,
      inBotFolder,
      change,
    };
  }
  // The session has the whole conversation, so there is nothing to send but an instruction.
  if (change && !continuation && state.sessionId)
    return {
      prompt: continuePrompt,
      attachmentIds: [],
      continuation: true,
      fresh: false,
      resumeSessionId: state.sessionId,
      inBotFolder,
      change,
    };
  // The task's own session missed what a separate one did, so it is told.
  if (returningFrom && state.previous && sessionId && !fresh) {
    const session = { id: sessionId, run: state.previous, latest: false };
    return {
      ...switchedTurn(db, task, {
        from: returningFrom,
        provider,
        model: task.model,
        context: "full",
        session,
        summary: null,
      }),
      continuation: true,
      fresh: false,
      inBotFolder,
      ...oneOff,
      ...(change ? { change } : {}),
    };
  }
  const fork = pendingFork(db, task, deviceId);
  if (fork && forkAt)
    return {
      // A session that already has the conversation only needs what to do next.
      prompt: [task.body.trim() ? task.body : continuePrompt, ...pending]
        .filter(Boolean)
        .join("\n\n"),
      attachmentIds: taskAttachments(db, task.id, { original: true, afterId: "" }),
      continuation: false,
      fresh: false,
      resumeSessionId: fork.sessionId,
      forkAt,
      inBotFolder,
      ...oneOff,
    };
  const resumes = continuation && Boolean(sessionId || resend);
  const original = resumes ? "" : standalonePrompt(db, task);
  // A forked task that isn't resuming its own session starts from the earlier conversation.
  const forked = Boolean(task.forkedFrom) && !resumes;
  let prompt = original;
  let attachmentIds = taskAttachments(db, task.id, { original: true, afterId: null });
  if (fresh) {
    attachmentIds = taskAttachments(db, task.id, { original: false, afterId: afterStart });
    // A slash command must come first, and these two providers shouldn't be sent replayed history.
    prompt = startsSeparate
      ? takeoverPrompt(db, task.id, original, {
          from: state.previous?.provider ?? provider,
          interrupted: false,
          resentAfterId: afterStart,
          messages: pending,
          summary: null,
          files,
        })
      : pending[0]?.trimStart().startsWith("/") ||
          provider === "antigravity" ||
          provider === "opencode"
        ? pending.filter(Boolean).join("\n\n")
        : handoffPrompt(db, task.id, original, {
            afterId: afterStart,
            messages: pending,
          });
  } else if (continuation) {
    if (sessionId || resend) {
      prompt = [retry && typeof data["prompt"] === "string" ? data["prompt"] : "", ...pending]
        .filter(Boolean)
        .join("\n\n");
      const retried =
        retry && Array.isArray(data["attachmentIds"]) ? data["attachmentIds"].map(String) : [];
      attachmentIds = [
        ...retried,
        ...taskAttachments(db, task.id, { original: false, afterId: afterStart }),
      ];
    } else {
      attachmentIds = taskAttachments(db, task.id, { original: true, afterId: "" });
      // If no provider session was saved, reconstruct the conversation from persisted text.
      const rows = db
        .prepare(
          "SELECT kind, message, data FROM events WHERE task_id = ? AND kind IN ('user.message', 'user.answer', 'agent.message') AND deleted_at IS NULL ORDER BY id",
        )
        .all(task.id);
      if (provider === "opencode" && rows.some((row) => row["kind"] === "agent.message"))
        throw new Error(
          "The OpenCode session is unavailable on this device. Start a new task to continue.",
        );
      // Google's replies on agy's terms object to replayed history, so fail visibly instead.
      if (provider === "antigravity" && rows.some((row) => row["kind"] === "agent.message"))
        throw new Error(
          "This task's Antigravity session is not available on this device. Start a new task to continue.",
        );
      const history = rows.map(
        (row) =>
          `${row["kind"] === "agent.message" ? "Agent" : "You"}: ${replyPrompt(row["message"], row["data"])}`,
      );
      prompt = [original, ...history].join("\n\n");
    }
  }
  return {
    prompt,
    attachmentIds,
    continuation,
    ...(forked ? { inheritedImageIds: forkedImages(db, task) } : {}),
    /** Starts a new session although an earlier one exists, or resends such a turn. */
    fresh: fresh || (resend && !sessionId),
    ...(sessionId ? { resumeSessionId: sessionId } : {}),
    /** Whether the session being resumed started in the bot's folder rather than General's. */
    inBotFolder,
    /** The change of model or agent this turn makes. */
    ...(change ? { change } : {}),
    ...oneOff,
  };
}
