import { agentProviderSchema, type Project, type TaskStatus } from "#schema";
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";

import type { ReplyComment } from "../../../contract/mod/comments";
import { sideQuestion } from "../../../shared/side-chats";
import type { Upload } from "../../../shared/prompt-drafts";
import styles from "../App.module.css";
import type { ContextUsage } from "./TaskActivity";
import { cachedCatalog, catalogModelLabel, defaultEffort } from "./agent-catalog";
import { PauseIcon } from "./icons";
import { hasCommand } from "./shortcuts";
import { PromptInput } from "./PromptInput";
import { ReplyResizer } from "./ReplyResizer";
import { AttachmentList, useImageAttachments } from "./Attachments";
import { CitationChips } from "./Citations";
import { CommentChips } from "./DiffComments";
import type { ReplyCitation } from "./reply-draft";
import type { ComposerDraft } from "./composer-draft";
import type { AgentDefaults } from "./preferences";
import type { PromptRules } from "./prompt-shortcuts";
import { providerLabels } from "./task-display";
import detail from "./TaskDetail.module.css";
import {
  PermissionModePicker,
  TaskPermissionStatus,
  TaskQuestion,
  type ModeControl,
  type TaskExecutionControl,
} from "./TaskPermissions";

export interface ReplyShortcuts {
  value: ComposerDraft;
  projects: Project[];
  defaults: AgentDefaults;
  rules: PromptRules;
  onChange: (next: ComposerDraft) => void;
}

/** The agent, model, and effort line; a button that opens the agent dialog when it can change. */
export function AgentSummary({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick?: () => void;
}) {
  if (!onClick) return label;
  return (
    <button
      type="button"
      className={styles.agentSummary}
      title="Change agent, model, or effort"
      disabled={disabled}
      onClick={onClick}
    >
      <span>{label}</span>
    </button>
  );
}

/** Stops a turn, or leaves a question that can wait until later. */
export function StopButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  /** Words beside the icon. */
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`${children ? "" : styles.iconButton} ${styles.stopButton}`}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <PauseIcon />
      {children}
    </button>
  );
}

const compactCount = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumSignificantDigits: 3,
});

/** The task reply composer stays separate from editing the original prompt. */
export function TaskReply({
  value,
  onChange,
  onSend,
  onStop,
  status,
  disabled,
  shortcuts,
  step,
  notices,
  contextUsage,
  resumeGauge,
  resumeDescription,
  execution,
  answering,
  mode,
  worktree,
  onPickAgent,
  cli = false,
  labels,
  attachments = [],
  onAttach,
  onRemoveAttachment,
  comments = [],
  onRemoveComment,
  citations = [],
  onChangeCitations,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Images sent with the next reply; pasting or dropping images adds to them. */
  attachments?: Upload[];
  onAttach?: (upload: Upload) => void;
  onRemoveAttachment?: (id: string) => void;
  /** Comments on the task's diff, sent with the next reply. */
  comments?: ReplyComment[];
  onRemoveComment?: (id: string) => void;
  /** Passages of earlier responses, sent with the next reply. */
  citations?: ReplyCitation[];
  onChangeCitations?: (next: ReplyCitation[]) => void;
  onSend: () => void;
  /** Stops a queued or running turn, unless `step` offers it. Only shown while it can be stopped. */
  onStop?: () => void;
  status: TaskStatus;
  disabled: boolean;
  shortcuts?: ReplyShortcuts;
  /** Where the task stands and what can be done about it, above everything else. */
  step?: ReactNode;
  /** Progress, warnings, and errors below the step. */
  notices?: ReactNode;
  contextUsage?: ContextUsage | null;
  resumeGauge?: ReactNode;
  resumeDescription?: string;
  execution?: TaskExecutionControl;
  /** While an agent question is pending, Send answers it instead of queueing a follow-up. */
  answering?: { agent: string; ready: boolean; pausable: boolean };
  /** The permission mode picker and its Shift+Tab handler, shown when a mode applies. */
  mode?: ModeControl;
  /** Shows whether the task uses a worktree, after the permission mode. */
  worktree?: ReactNode;
  /** Opens the agent dialog from the agent summary line. */
  onPickAgent?: () => void;
  /** The latest run was in the Bottleneck CLI. */
  cli?: boolean;
  /** Replaces wording that only fits a task. */
  labels?: { placeholder: string; stop: string };
}) {
  const inputId = useId();
  // A dragged height lasts until the box is emptied, so the next reply starts automatic.
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    if (value === "") setHeight(null);
  }, [value]);
  const waiting = status === "working" || status === "queued" || Boolean(execution?.state?.runId);
  // An answer goes to the agent's question, which cannot carry images.
  const images = useImageAttachments(
    attachments.length,
    (upload) => onAttach?.(upload),
    disabled || !onAttach || Boolean(answering),
  );
  const sendable =
    !images.uploading &&
    (Boolean(value.trim()) ||
      attachments.length > 0 ||
      (answering ? answering.ready : comments.length > 0 || citations.length > 0));
  const stopLabel = answering?.pausable ? "Pause and answer later" : (labels?.stop ?? "Stop task");
  const placeholder = answering
    ? `Answer ${answering.agent}’s question…`
    : waiting
      ? "Add instructions for the next turn…"
      : (labels?.placeholder ?? "Answer, request changes, or ask for a follow-up…");
  const catalog = shortcuts
    ? cachedCatalog(
        agentProviderSchema.parse(shortcuts.value.provider || shortcuts.defaults.provider),
      )
    : undefined;
  return (
    <form
      {...images.handlers}
      className={`${detail.dock} ${images.dragging ? styles.dropTarget : ""}`}
      data-status={step ? status : undefined}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLTextAreaElement) mode?.onKeyDown(event);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && sendable) onSend();
      }}
    >
      {step}
      <div className={detail.notices}>
        {notices}
        {execution && <TaskPermissionStatus control={execution} />}
        {execution?.answering && <TaskQuestion control={execution} headline={!step} />}
      </div>
      <CitationChips
        citations={citations}
        answering={Boolean(answering)}
        disabled={disabled}
        onChange={(next) => onChangeCitations?.(next)}
        onSend={() => {
          if (!disabled && sendable) onSend();
        }}
      />
      <CommentChips
        comments={comments}
        answering={Boolean(answering)}
        onRemove={disabled ? undefined : onRemoveComment}
      />
      <div className={detail.attached}>
        <AttachmentList
          attachments={attachments}
          uploading={images.uploading}
          onRemove={disabled ? undefined : onRemoveAttachment}
        />
        {images.error && (
          <p role="alert" className={styles.error}>
            {images.error}
          </p>
        )}
      </div>
      <div
        className={detail.reply}
        data-resized={height === null ? undefined : ""}
        style={{ "--reply-height": `${height ?? 0}px` } as CSSProperties}
      >
        <ReplyResizer height={height} onChange={setHeight} />
        {shortcuts ? (
          <PromptInput
            id={inputId}
            label={false}
            ariaLabel="Reply to the agent"
            value={{ ...shortcuts.value, body: value }}
            onChange={(next) => {
              onChange(next.body);
              shortcuts.onChange(next);
            }}
            projects={shortcuts.projects}
            defaults={shortcuts.defaults}
            rules={shortcuts.rules}
            rows={1}
            disabled={disabled}
            required={false}
            showHelp={false}
            placeholder={placeholder}
            onKeyDown={(event) => {
              if (
                event.nativeEvent.isComposing ||
                event.key !== "Enter" ||
                !hasCommand(event.nativeEvent)
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (!disabled && sendable) onSend();
            }}
          />
        ) : (
          <textarea
            id={inputId}
            aria-label="Reply to the agent"
            rows={1}
            value={value}
            disabled={disabled}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.nativeEvent.isComposing ||
                event.key !== "Enter" ||
                !hasCommand(event.nativeEvent)
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (!disabled && sendable) onSend();
            }}
          />
        )}
      </div>
      <div className={detail.settings}>
        {shortcuts && (
          <p className={styles.help} role="status">
            <AgentSummary
              label={[
                `${providerLabels[agentProviderSchema.parse(shortcuts.value.provider || shortcuts.defaults.provider)]}${cli ? " CLI" : ""}`,
                catalogModelLabel(catalog, shortcuts.value.model || null) ?? "CLI default",
                shortcuts.value.effortLevel ||
                  defaultEffort(catalog, shortcuts.value.model || null) ||
                  "default effort",
              ].join(" · ")}
              disabled={disabled}
              {...(onPickAgent && { onClick: onPickAgent })}
            />
          </p>
        )}
        {mode && <PermissionModePicker {...mode} />}
        {worktree}
        <div className={detail.send}>
          {resumeGauge}
          {contextUsage && (
            <span
              className={styles.resumeGauge}
              title={`${contextUsage.used.toLocaleString()} / ${contextUsage.limit.toLocaleString()} tokens reported by Codex`}
            >
              {!resumeGauge && `${compactCount.format(contextUsage.used)} context · `}
              {Math.round((contextUsage.used / contextUsage.limit) * 100)}% used
            </span>
          )}
          {waiting && onStop && (
            <StopButton label={stopLabel} disabled={disabled} onClick={onStop} />
          )}
          {execution?.answering && (
            <button
              type="button"
              title="Skip question"
              disabled={execution.busy}
              onClick={() => void execution.answering?.skip()}
            >
              Skip
            </button>
          )}
          {/* Highlighted once it can send. Until then, the step's button is the next one. */}
          <button
            className={sendable ? styles.primary : undefined}
            disabled={disabled || !sendable}
            aria-describedby={resumeDescription}
          >
            {sideQuestion(value) !== null ? "Ask" : answering ? "Answer" : "Send"} <kbd>⌘↵</kbd>
          </button>
        </div>
      </div>
    </form>
  );
}
