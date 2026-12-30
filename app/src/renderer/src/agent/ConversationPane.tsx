import { MAX_CITATIONS } from "#api";
import { GENERAL_PROJECT_ID, agentProviderSchema, type Run, type Task } from "#schema";
import { useEffect, useId, useRef, useState } from "react";

import { api } from "../api";
import app from "../App.module.css";
import { focusCitation } from "../board/Citations";
import type { ComposerDraft } from "../board/composer-draft";
import { useForkCommand } from "../board/fork-task";
import { CloseIcon } from "../board/icons";
import { OpenLinkInPane } from "../board/LinkMenu";
import type { TaskFilePreview } from "../board/links";
import { ResumeGauge, useResumeEstimate } from "../board/ResumeGauge";
import { TaskActivity, type ContextUsage } from "../board/TaskActivity";
import { sideQuestionCommand } from "../board/prompt-shortcuts";
import { useSideChats } from "../board/use-side-chats";
import { sideQuestion } from "../../../shared/side-chats";
import { errorMessage, needsInputLabels, providerLabels } from "../board/task-display";
import { executionModeControl, useTaskExecution } from "../board/TaskPermissions";
import { TaskReply } from "../board/TaskReply";
import type { BoardState } from "../board/use-board";
import type { ReplyCitation } from "../board/reply-draft";
import { useReplyDraft } from "../board/use-reply-draft";
import styles from "./agent.module.css";
import { FreshStartNotice, useTimeReached, type ContextChoice } from "./FreshStartNotice";
import type { Conversation } from "./use-conversation";

type AgentChoice = Pick<ComposerDraft, "provider" | "model" | "effortLevel">;

const agentOf = (source: {
  provider: Task["provider"];
  model: string | null;
  effortLevel: string | null;
}): AgentChoice => ({
  provider: source.provider ?? "",
  model: source.model ?? "",
  effortLevel: source.effortLevel ?? "",
});

const ignore = () => {};

function statusText(task: Task | null): string | null {
  if (task?.status === "working") return "Working…";
  if (task?.status === "queued") return "Starting…";
  return task?.needsInputReason ? needsInputLabels[task.needsInputReason] : null;
}

/**
 * The conversation with Bottleneck's agent, beside the current page. It shows the same activity
 * and reply box as task detail, without the parts about finishing work.
 */
export function ConversationPane({
  conversation,
  board,
  onClose,
  onOpenFile,
  hasUnsavedFileChanges,
}: {
  conversation: Conversation;
  board: Pick<BoardState, "projects" | "defaults">;
  onClose: () => void;
  onOpenFile: (taskId: string, preview: TaskFilePreview) => void;
  hasUnsavedFileChanges: boolean;
}) {
  const { task, busy } = conversation;
  const root = useRef<HTMLElement>(null);
  const execution = useTaskExecution(task?.id);
  const { answering } = execution;
  const { command: forkCommand, setPoint: setForkPoint } = useForkCommand(
    task?.id,
    Boolean(answering),
  );
  const [forkError, setForkError] = useState<string | null>(null);
  // One draft for the pane, so it survives starting over and exists before the first message.
  const { draft, update } = useReplyDraft("conversation");
  const [choice, setChoice] = useState<AgentChoice | null>(null);
  const [history, setHistory] = useState<{ taskId: string; runs: Run[] } | null>(null);
  const runs = task && history?.taskId === task.id ? history.runs : undefined;
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const agent = choice ?? agentOf(task ?? board.defaults);
  const running = task?.status === "working" || task?.status === "queued";
  const turnLock = running ? "Wait for the current turn to finish." : undefined;
  const mode = executionModeControl(execution);
  const lastRun = runs?.at(-1);
  const sideChats = useSideChats(task?.id, true, lastRun, board.defaults);
  const [sideError, setSideError] = useState<string | null>(null);
  const [context, setContext] = useState<ContextChoice | null>(null);
  const provider = task && !running ? (runs?.at(-1)?.provider ?? task.provider) : null;
  const resumeEstimate = useResumeEstimate(
    task?.id ?? "",
    task?.updatedAt ?? 0,
    provider === "claude" || provider === "codex" ? provider : null,
  );
  const resumeDescription = useId();
  const cold = useTimeReached(resumeEstimate?.freshAt ?? null);

  useEffect(() => root.current?.querySelector("textarea")?.focus(), []);

  useEffect(() => {
    if (!task) return;
    let current = true;
    void api.call("runs.list", { taskId: task.id }).then(
      (result) => {
        if (current) setHistory({ taskId: task.id, runs: result.runs });
      },
      () => {}, // Activity still shows the messages without run details.
    );
    return () => {
      current = false;
    };
  }, [task?.id, task?.updatedAt]);

  /** Clears what was sent, keeping anything typed or attached since. */
  function clearSent(
    body: string,
    attachments: readonly { id: string }[],
    citations: readonly ReplyCitation[] = [],
  ) {
    const sent = new Set(attachments.map((image) => image.id));
    const cited = new Map(citations.map(({ id, comment }) => [id, comment]));
    update((current) => ({
      body: current.body === body ? "" : current.body,
      attachments: current.attachments.filter((image) => !sent.has(image.id)),
      citations: current.citations.filter(
        ({ id, comment }) => !cited.has(id) || cited.get(id) !== comment,
      ),
    }));
  }

  async function send() {
    const { body, attachments, citations } = draft;
    const message = body.trim();
    setSideError(null);
    setForkError(null);
    const question = sideQuestion(body);
    if (question !== null) {
      try {
        await sideChats.askFromReply(question);
        clearSent(body, []);
      } catch (reason) {
        setSideError(errorMessage(reason));
      }
      return;
    }
    if (message.toLowerCase() === "/fork" && !answering) {
      if (forkCommand) {
        clearSent(body, []);
        forkCommand.open?.();
      } else {
        setForkError("No completed response is available to fork.");
      }
      return;
    }
    if (task && message === "/compact" && !answering) {
      if (await conversation.compact(task.id)) clearSent(body, []);
      return;
    }
    if (answering) {
      // With every question answered by a choice, typed text becomes a follow-up instead.
      const followUp = answering.chosenAll ? message : "";
      if (!(await answering.answer(followUp ? "" : body))) return;
      if (!followUp) {
        clearSent(body, []);
        return;
      }
    }
    const preferences = {
      model: agent.model.trim() || null,
      effortLevel: agent.effortLevel.trim() || null,
    };
    if (task && choice && !(await conversation.update({ id: task.id, ...preferences }))) return;
    const sent = await conversation.send({
      message,
      attachments: attachments.map(({ id, filename }) => ({ id, filename })),
      ...(task && context && { context }),
      ...(citations.length > 0 && { citations }),
      ...(!task && {
        ...preferences,
        provider: agentProviderSchema.parse(agent.provider || board.defaults.provider),
      }),
    });
    if (!sent) return;
    setChoice(null);
    setContext(null);
    clearSent(body, attachments, citations);
  }

  function startOver() {
    if (!task) return;
    const message =
      "Start over? This removes the conversation. Bot keeps what it has saved to its memory.";
    if (
      !window.confirm(
        hasUnsavedFileChanges ? `${message} Unsaved file edits will be lost.` : message,
      )
    )
      return;
    setChoice(null);
    setContext(null);
    void conversation.startOver(task.id);
  }

  return (
    <aside
      ref={root}
      className={styles.pane}
      aria-label="Bottleneck agent"
      data-agent-pane=""
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
          return;
        event.preventDefault();
        onClose();
      }}
    >
      <header className={styles.header}>
        <h2>Bottleneck agent</h2>
        <span className={app.help} role="status">
          {statusText(task)}
        </span>
        {task && (
          <>
            <button
              className={app.textButton}
              disabled={busy || running || context === "new"}
              title="Start a new session with your next message, keeping this conversation"
              onClick={() => {
                setContext("new");
                root.current?.querySelector("textarea")?.focus();
              }}
            >
              New topic
            </button>
            <button className={app.textButton} disabled={busy} onClick={startOver}>
              Start over
            </button>
          </>
        )}
        <button
          className={app.iconButton}
          aria-label="Close Bottleneck agent"
          title="Close (Esc)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div className={styles.messages}>
        {task ? (
          <OpenLinkInPane value={(url) => onOpenFile(task.id, { kind: "browser", url })}>
            <TaskActivity
              key={task.id}
              taskId={task.id}
              onOpenFile={(preview) => onOpenFile(task.id, preview)}
              runs={runs}
              prompt={task.body}
              promptCreatedAt={task.createdAt}
              taskUpdatedAt={task.updatedAt}
              onOriginalImageCount={ignore}
              onContextUsage={setContextUsage}
              onForkPoint={setForkPoint}
              fold={false}
              onCite={
                draft.citations.length >= MAX_CITATIONS
                  ? undefined
                  : (excerpt) => {
                      const id = crypto.randomUUID();
                      update((current) => ({
                        citations: [...current.citations, { id, excerpt }],
                      }));
                      focusCitation(id);
                    }
              }
              sideChats={sideChats}
              onAddToReply={(text) =>
                update((current) => ({
                  body: [current.body.trimEnd(), text].filter(Boolean).join("\n\n"),
                }))
              }
            />
          </OpenLinkInPane>
        ) : (
          <p className={app.help}>
            Ask what needs you, plan work, or have tasks added to To do. This conversation stays off
            the board.
          </p>
        )}
        {[
          sideError,
          conversation.error,
          forkError,
          draft.error && "Could not save or restore your unsent message.",
        ].map((message) =>
          message ? (
            <p key={String(message)} role="alert" className={app.error}>
              {String(message)}
            </p>
          ) : null,
        )}
      </div>
      {task && !running && !answering && (
        <FreshStartNotice
          choice={context}
          // A slash command runs in the session it was typed for.
          cold={cold && !draft.body.trimStart().startsWith("/")}
          contextTokens={resumeEstimate?.cache.contextTokens ?? null}
          onChange={setContext}
        />
      )}
      <TaskReply
        {...(task && { execution })}
        {...(resumeEstimate && {
          resumeGauge: <ResumeGauge id={resumeDescription} cache={resumeEstimate.cache} />,
          resumeDescription,
        })}
        {...(answering && {
          answering: {
            agent: providerLabels[execution.state?.provider ?? board.defaults.provider],
            ready: answering.chosenAll,
            pausable: answering.pausable,
          },
        })}
        {...(mode && { mode })}
        contextUsage={task ? contextUsage : null}
        labels={{ placeholder: "Message the agent…", stop: "Stop" }}
        value={draft.body}
        onChange={(body) => {
          setForkError(null);
          update(() => ({ body }));
        }}
        attachments={draft.attachments}
        onAttach={(upload) =>
          update((current) => ({ attachments: [...current.attachments, upload] }))
        }
        onRemoveAttachment={(id) =>
          update((current) => ({
            attachments: current.attachments.filter((image) => image.id !== id),
          }))
        }
        citations={draft.citations}
        onChangeCitations={(citations) => update(() => ({ citations }))}
        onSend={() => void send()}
        onStop={() => {
          if (!task) return;
          // A paused question stays ready to answer after the agent stops.
          void conversation.update(
            answering?.pausable
              ? { id: task.id, status: "needs_input", needsInputReason: "question" }
              : { id: task.id, status: "draft" },
          );
        }}
        status={task?.status ?? "draft"}
        // Disabling the box would drop focus after each message. Overlapping sends are ignored.
        disabled={false}
        shortcuts={{
          value: { body: draft.body, projectId: GENERAL_PROJECT_ID, ...agent },
          projects: board.projects,
          defaults: board.defaults,
          rules: {
            projectLocked: "Bot runs in its own folder.",
            agentLocked: task ? "Start over to use another agent." : undefined,
            modelLocked: turnLock,
            effortLocked: turnLock,
            commands: [
              ...(lastRun && lastRun.provider !== "antigravity" ? [sideQuestionCommand] : []),
              ...(forkCommand ? [forkCommand] : []),
            ],
          },
          onChange: ({ provider, model, effortLevel }) => {
            if (
              provider !== agent.provider ||
              model !== agent.model ||
              effortLevel !== agent.effortLevel
            )
              setChoice({ provider, model, effortLevel });
          },
        }}
      />
    </aside>
  );
}
