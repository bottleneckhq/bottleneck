import { agentProviderSchema, type Project, type TaskStatus } from "#schema";
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";

import type { ReplyComment } from "../../../contract/mod/comments";
import type { Upload } from "../../../shared/prompt-drafts";
import styles from "../App.module.css";
import { cachedCatalog, catalogModelLabel, defaultEffort } from "./agent-catalog";
import { PauseIcon } from "./icons";
import { hasCommand } from "./shortcuts";
import { PromptInput } from "./PromptInput";
import { ReplyResizer } from "./ReplyResizer";
import { AttachmentList, useImageAttachments } from "./Attachments";
import { CommentChips } from "./DiffComments";
import type { ComposerDraft } from "./composer-draft";
import type { AgentDefaults } from "./preferences";
import type { PromptRules } from "./prompt-shortcuts";
import {
  PermissionModePicker,
  TaskPermissionStatus,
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

/** The task reply composer stays separate from editing the original prompt. */
export function TaskReply({
  value,
  onChange,
  onSend,
  onStop,
  status,
  disabled,
  shortcuts,
  actions,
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
  onSend: () => void;
  /** Stops a queued or running task; the button only shows while it can be stopped. */
  onStop?: () => void;
  status: TaskStatus;
  disabled: boolean;
  shortcuts?: ReplyShortcuts;
  /** Task actions shown at the right of the agent summary line. */
  actions?: ReactNode;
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
      (answering ? answering.ready : comments.length > 0));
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
      className={`${styles.respondBox} ${images.dragging ? styles.dropTarget : ""}`}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLTextAreaElement) mode?.onKeyDown(event);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && sendable) onSend();
      }}
    >
      {execution && <TaskPermissionStatus control={execution} />}
      <CommentChips
        comments={comments}
        answering={Boolean(answering)}
        onRemove={disabled ? undefined : onRemoveComment}
      />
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
      <div
        className={styles.replyShell}
        data-resized={height === null ? undefined : ""}
        style={{ "--reply-height": `${height ?? 0}px` } as CSSProperties}
      >
        <ReplyResizer height={height} onChange={setHeight} />
        <span className={styles.replyHint}>⌘↵ to send</span>
        <span className={styles.replyPrompt} aria-hidden="true">
          $
        </span>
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
            rows={2}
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
            rows={2}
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
        <div className={styles.replyActions}>
          {waiting && onStop && (
            <button
              type="button"
              className={`${styles.iconButton} ${styles.stopButton}`}
              title={stopLabel}
              aria-label={stopLabel}
              disabled={disabled}
              onClick={onStop}
            >
              <PauseIcon />
            </button>
          )}
          <button
            className={styles.primary}
            disabled={disabled || !sendable}
            aria-describedby={resumeDescription}
          >
            {answering ? "Answer" : "Send"}
          </button>
        </div>
        {resumeGauge && <div className={styles.replyResumeGauge}>{resumeGauge}</div>}
      </div>
      {(shortcuts || actions || execution) && (
        <div className={styles.replyFooter}>
          {shortcuts && (
            <p className={styles.help} role="status">
              {shortcuts.projects.find((project) => project.id === shortcuts.value.projectId)
                ?.name ?? "Project"}{" "}
              ·{" "}
              <AgentSummary
                label={[
                  `${shortcuts.value.provider || shortcuts.defaults.provider}${cli ? " CLI" : ""}`,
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
          {mode && (
            <>
              <span aria-hidden="true">|</span>
              <PermissionModePicker {...mode} />
            </>
          )}
          {worktree}
          {actions && <div className={styles.replyFooterActions}>{actions}</div>}
        </div>
      )}
    </form>
  );
}
