import { agentProviderSchema, uuidv7, type AgentProvider, type Event, type Run } from "#schema";
import { z } from "zod";

import { switchTargets } from "../../shared/agent-switch.js";
import {
  sideChatRequestSchema,
  type SideChat,
  type SideChatRequest,
  type SideExchange,
} from "../../shared/side-chats.js";
import { findForkPoint } from "../agents/fork-point.js";
import type {
  AgentAdapter,
  SessionHandle,
  SessionRequest,
  SessionResult,
} from "../agents/types.js";
import { transaction, type Database } from "../db/connection.js";
import { createEventsRepository } from "../repositories/events.js";
import { agentName } from "./agent-switch.js";
import { sideContext, sideQuestionNote, sideQuestionPrompt } from "./handoff.js";
import type { ExecutionStore } from "./store.js";
import { standalonePrompt } from "./task-turn.js";

const questionKind = "side.question";
const answerKind = "side.answer";
/** Also records a question the user stopped. */
const failedKind = "side.failed";

const questionSchema = z.object({
  /** Left out of a chat's first question, whose own ID names the chat. */
  chatId: z.string().optional(),
  responseId: z.string().optional(),
  quote: z.string().optional(),
  provider: agentProviderSchema,
  model: z.string().nullable(),
  effortLevel: z.string().nullable(),
});
const outcomeSchema = z.object({
  questionId: z.string(),
  provider: agentProviderSchema,
  /** The chat's own provider session, for the next question. */
  sessionId: z.string().optional(),
  recentOnly: z.boolean().optional(),
  stopped: z.boolean().optional(),
});

interface Exchange {
  event: Event;
  asked: z.output<typeof questionSchema>;
  outcome: (z.output<typeof outcomeSchema> & { event: Event }) | null;
}

interface Live {
  chatId: string;
  progress: string | null;
  handle: SessionHandle | null;
  stopped: boolean;
  done: Promise<void>;
}

/**
 * Answers questions beside a task's conversation, which never sees them. Each chat has its own
 * copy of the provider session, so asking doesn't wait for the task's turn, use an execution slot,
 * or change the task's status or activity time.
 */
export function createSideChats({
  db,
  deviceId,
  store,
  adapters,
  folders = () => ({ folder: null }),
  forkPoint = findForkPoint,
  now = Date.now,
  report = console.error,
}: {
  db: Database;
  deviceId: string;
  store: Pick<ExecutionStore, "tasks" | "runs" | "lastRun" | "sideRequest">;
  adapters: Partial<Record<AgentProvider, AgentAdapter>>;
  /** The task's worktree, and its extra directories when some have worktrees too. */
  folders?: (taskId: string) => { folder: string | null; extra?: readonly string[] };
  forkPoint?: (
    provider: "claude" | "codex",
    sessionId: string,
    at: number,
  ) => Promise<string | null>;
  now?: () => number;
  report?: (error: unknown) => void;
}) {
  const events = createEventsRepository(db);
  /** Questions being answered, by the question's event. */
  const live = new Map<string, Live>();
  let stopping = false;

  function record(taskId: string, kind: string, message: string, data: Event["data"]): Event {
    return transaction(db, () => {
      const timestamp = now();
      const event = events.insert({
        id: uuidv7(),
        taskId,
        runId: null,
        kind,
        message,
        data,
        createdAt: timestamp,
        updatedAt: timestamp,
        deletedAt: null,
        deviceId,
      });
      db.prepare("INSERT INTO change_log (entity, entity_id, changed_at) VALUES (?, ?, ?)").run(
        "event",
        event.id,
        timestamp,
      );
      return event;
    });
  }

  /** Every chat's exchanges, keyed by the chat's ID, oldest first. */
  function read(taskId: string): Map<string, Exchange[]> {
    const chats = new Map<string, Exchange[]>();
    const asked = new Map<string, Exchange>();
    for (const event of events.listKinds(taskId, [questionKind, answerKind, failedKind])) {
      if (event.kind === questionKind) {
        const data = questionSchema.safeParse(event.data).data;
        if (!data) continue;
        const exchange: Exchange = { event, asked: data, outcome: null };
        const chatId = data.chatId ?? event.id;
        chats.set(chatId, [...(chats.get(chatId) ?? []), exchange]);
        asked.set(event.id, exchange);
      } else {
        const outcome = outcomeSchema.safeParse(event.data).data;
        const exchange = outcome && asked.get(outcome.questionId);
        if (exchange) exchange.outcome = { ...outcome, event };
      }
    }
    return chats;
  }

  function shown({ event, asked, outcome }: Exchange): SideExchange {
    const running = live.get(event.id);
    return {
      id: event.id,
      question: event.message ?? "",
      quote: asked.quote ?? null,
      askedAt: event.createdAt,
      ...(outcome
        ? {
            state:
              outcome.event.kind === answerKind
                ? "answered"
                : outcome.stopped
                  ? "stopped"
                  : "failed",
            message: outcome.event.message,
          }
        : running
          ? { state: "answering", message: running.progress }
          : { state: "failed", message: "Bottleneck closed before this was answered." }),
    };
  }

  function list(taskId: string): SideChat[] {
    return [...read(taskId)].map(([id, exchanges]) => ({
      id,
      responseId: exchanges[0]!.asked.responseId ?? null,
      provider: exchanges[0]!.asked.provider,
      recentOnly: exchanges.some(({ outcome }) => outcome?.recentOnly === true),
      exchanges: exchanges.map(shown),
    }));
  }

  /** Runs one session. Reports its ID as soon as it is known, so a stopped answer can continue. */
  async function run(
    provider: AgentProvider,
    request: SessionRequest,
    entry: Live,
    onSession: (id: string) => void,
  ): Promise<SessionResult> {
    const adapter = adapters[provider];
    if (!adapter) throw new Error(`${agentName(provider)} is unavailable.`);
    const handle = adapter.start(request, (event) => {
      if (event.sessionId) onSession(event.sessionId);
      if (event.kind === "agent.command_started" || event.kind === "agent.message")
        entry.progress = event.message.trim().split("\n")[0]!.slice(0, 200) || entry.progress;
    });
    entry.handle = handle;
    return handle.done;
  }

  async function answer(taskId: string, source: Run, earlier: Exchange[], current: Exchange) {
    const entry = live.get(current.event.id)!;
    const { provider, model, effortLevel, responseId } = current.asked;
    let sessionId: string | undefined;
    let recentOnly = false;
    let result: SessionResult;
    try {
      const task = store.tasks.get(taskId);
      if (!task) throw new Error("This task is no longer available.");
      const { folder, extra } = folders(taskId);
      const base = store.sideRequest(
        task,
        {
          ...source,
          // Set below, with how to use it.
          sessionId: null,
          provider,
          model: model ?? "cli-default",
          effort: { ...source.effort, level: effortLevel },
        },
        folder,
        extra,
      );
      const question = current.event.message ?? "";
      const quote = current.asked.quote ?? null;
      const prompt = sideQuestionPrompt(sideQuestionNote, question, quote);
      const own = [...earlier]
        .reverse()
        .find(({ outcome }) => outcome?.sessionId && outcome.event.deviceId === deviceId)
        ?.outcome?.sessionId;
      const response = responseId ? events.get(responseId) : null;
      let copy: Partial<SessionRequest> | null = null;
      if (own) copy = { resumeSessionId: own };
      else if (
        earlier.length === 0 &&
        source.sessionId &&
        source.deviceId === deviceId &&
        source.provider === provider &&
        (provider === "claude" || provider === "codex")
      ) {
        const forkAt =
          response && (await forkPoint(provider, source.sessionId, response.createdAt));
        // Without a response to end at, the copy also has what a running turn has done so far.
        if (!response) copy = { resumeSessionId: source.sessionId, copySession: true };
        else if (forkAt) copy = { resumeSessionId: source.sessionId, forkAt };
      }
      const onSession = (id: string) => (sessionId = id);
      const stopped: SessionResult = { ok: false, cancelled: true, message: "" };
      result = entry.stopped
        ? stopped
        : copy
          ? await run(provider, { ...base, ...copy, prompt }, entry, onSession)
          : { ok: false, cancelled: false, message: "" };
      // The session can be gone, or on another device. Recent messages still answer most questions.
      if (!result.ok && !sessionId && !entry.stopped) {
        recentOnly = true;
        const context = sideContext(
          db,
          taskId,
          standalonePrompt(db, task),
          response && { response, provider: source.provider },
          earlier.flatMap(({ event, outcome }) =>
            outcome?.event.kind === answerKind
              ? [{ question: event.message ?? "", answer: outcome.event.message ?? "" }]
              : [],
          ),
        );
        result = await run(
          provider,
          { ...base, prompt: `${context}\n\n${prompt}` },
          entry,
          onSession,
        );
      }
    } catch (error) {
      result = {
        ok: false,
        cancelled: false,
        message: error instanceof Error ? error.message : "The question could not be answered.",
      };
    }
    const answered = result.ok && Boolean(result.message.trim());
    const stopped = !answered && (entry.stopped || result.cancelled);
    record(
      taskId,
      answered ? answerKind : failedKind,
      answered
        ? result.message.trim()
        : stopped
          ? "Stopped"
          : result.message.trim() || `${agentName(provider)} didn't answer.`,
      {
        questionId: current.event.id,
        provider,
        ...(sessionId && { sessionId }),
        ...(recentOnly && { recentOnly }),
        ...(stopped && { stopped }),
      },
    );
  }

  function ask(request: Extract<z.output<typeof sideChatRequestSchema>, { action: "ask" }>) {
    if (stopping) throw new Error("Bottleneck is closing.");
    const { taskId, chatId, responseId, quote, question, fallback } = request;
    const task = store.tasks.get(taskId);
    if (!task) throw new Error("This task is no longer available.");
    const earlier = chatId ? read(taskId).get(chatId) : [];
    if (!earlier) throw new Error("This side question is no longer available.");
    if (earlier.some(({ event }) => live.has(event.id)))
      throw new Error("Wait for the current answer, or stop it.");
    const first = earlier[0]?.asked;
    const about = first ? first.responseId : responseId;
    const response = about ? events.get(about) : null;
    if (about && (response?.taskId !== taskId || response.kind !== "run.exited"))
      throw new Error("This response is no longer available.");
    const source = response?.runId ? store.runs.get(response.runId) : store.lastRun(taskId);
    if (!source) throw new Error("Start the task before asking a side question.");
    // Google objects to sending Antigravity's replies to other sessions.
    if (source.provider === "antigravity")
      throw new Error("Side questions aren't available for Antigravity.");
    const agent = first ?? {
      ...(switchTargets.includes(source.provider)
        ? {
            provider: source.provider,
            model: source.model === "cli-default" ? null : source.model,
            effortLevel: source.effort.level,
          }
        : fallback),
    };
    if (!switchTargets.includes(agent.provider))
      throw new Error(`Side questions aren't available for ${agentName(agent.provider)}.`);
    const asked = {
      ...(chatId && { chatId }),
      ...(about && { responseId: about }),
      ...(quote && { quote }),
      provider: agent.provider,
      model: agent.model,
      effortLevel: agent.effortLevel,
    };
    const event = record(taskId, questionKind, question, asked);
    const entry: Live = {
      chatId: chatId ?? event.id,
      progress: null,
      handle: null,
      stopped: false,
      done: Promise.resolve(),
    };
    live.set(event.id, entry);
    entry.done = answer(taskId, source, earlier, { event, asked, outcome: null })
      .catch(report)
      .finally(() => live.delete(event.id));
  }

  function cancel(entry: Live) {
    entry.stopped = true;
    entry.handle?.cancel();
  }

  return {
    handle(input: SideChatRequest): SideChat[] {
      const request = sideChatRequestSchema.parse(input);
      if (request.action === "ask") ask(request);
      if (request.action === "stop")
        for (const entry of live.values()) if (entry.chatId === request.chatId) cancel(entry);
      return list(request.taskId);
    },
    /** The chats' provider sessions, so their usage counts toward their tasks. */
    sessions: () =>
      db
        .prepare(
          `SELECT DISTINCT task_id, json_extract(data, '$.provider') AS provider,
             json_extract(data, '$.sessionId') AS session_id FROM events
           WHERE kind IN (?, ?) AND json_extract(data, '$.sessionId') IS NOT NULL`,
        )
        .all(answerKind, failedKind)
        .map((row) => ({
          taskId: String(row["task_id"]),
          provider: agentProviderSchema.parse(row["provider"]),
          sessionId: String(row["session_id"]),
        })),
    isIdle: () => live.size === 0,
    async stop() {
      stopping = true;
      const pending = [...live.values()];
      pending.forEach(cancel);
      await Promise.all(pending.map(({ done }) => done));
    },
  };
}
export type SideChats = ReturnType<typeof createSideChats>;
