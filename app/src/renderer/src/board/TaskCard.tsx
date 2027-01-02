import type { Task } from "#schema";
import { type ButtonHTMLAttributes, useEffect, useState } from "react";

import { claudeAliasName, isClaudeAlias } from "../../../shared/claude-models";
import styles from "../App.module.css";
import { useOpenInTab } from "./open-reference";
import type { TaskActivityPreview } from "./activity-preview";
import { catalogModelLabel, selectedModel } from "./agent-catalog";
import { BranchIcon, FireIcon, hasProviderMark, ProviderMark, TerminalIcon } from "./icons";
import { useResumeEstimate } from "./ResumeGauge";
import { StatusBadge } from "./StatusBadge";
import { useNestedIdMenu, useTaskIdMenuProps } from "./TaskIdMenu";
import {
  formatAgo,
  needsInputLabels,
  providerLabels,
  readinessLabel,
  taskAgent,
  taskPromptPreview,
} from "./task-display";
import { useCachedAgentCatalog } from "./use-agent-catalog";
import type { CardWorkspace } from "./use-workspaces";

// The longest known cache lifetime reported by Claude.
const maxCacheAgeMs = 60 * 60 * 1_000;

/** A task summary card. The board adds drag handlers through the button props. */
export function TaskCard({
  task,
  projectName,
  epicTitle,
  onOpenEpic,
  selected,
  showStatus = false,
  running = false,
  cli = false,
  activityPreview,
  workspace,
  waitingFor,
  showWarmCacheIndicator = false,
  showTerminalIndicator = false,
  className,
  ...props
}: {
  task: Task;
  /** Omitted on a project's own page, where every card shares the project. */
  projectName?: string | undefined;
  /** The title of the epic the task belongs to, if any. */
  epicTitle?: string | undefined;
  /** Opens the epic when its tag is clicked. */
  onOpenEpic?: ((id: string) => void) | undefined;
  selected: boolean;
  /** Show the status on cards displayed outside a status column. */
  showStatus?: boolean;
  /** An agent run is live, including while the task waits on the user. */
  running?: boolean;
  /** The latest run was in the Bottleneck CLI. */
  cli?: boolean;
  activityPreview?: TaskActivityPreview | undefined;
  workspace?: CardWorkspace | undefined;
  /** The unfinished tasks this draft depends on. Absent when its order isn't known. */
  waitingFor?: readonly Task[] | undefined;
  showWarmCacheIndicator?: boolean;
  showTerminalIndicator?: boolean;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const taskIdMenuProps = useTaskIdMenuProps();
  const openEpicMenu = useNestedIdMenu();
  const openInTab = useOpenInTab();
  // A queued task with no model runs on the CLI's default; show it from the
  // catalog, as the task detail does. Drafts still resolve project and app
  // defaults when queued, so they show only an explicit choice.
  const usesCliDefault = task.provider !== null && task.status !== "draft" && !task.model;
  const showClaudeLabel = task.provider === "claude" && (usesCliDefault || Boolean(task.model));
  const catalog = useCachedAgentCatalog(usesCliDefault || showClaudeLabel ? task.provider : null);
  // Finished work with only an alias never recorded its version; the alias's current one may differ.
  const versionUnknown =
    showClaudeLabel &&
    isClaudeAlias(task.model) &&
    ["needs_input", "pending_approval", "done"].includes(task.status);
  const model = versionUnknown
    ? claudeAliasName(task.model)
    : showClaudeLabel
      ? catalogModelLabel(catalog, task.model)
      : (task.model ?? (usesCliDefault ? selectedModel(catalog, null)?.id : undefined));
  const preview =
    task.status === "draft" || task.status === "queued"
      ? taskPromptPreview(task)
      : activityPreview?.text;
  const reason = activityPreview?.question ? "question" : task.needsInputReason;
  const now = useNow();
  const checkWarmCache =
    showWarmCacheIndicator &&
    task.provider === "claude" &&
    !running &&
    task.status !== "queued" &&
    task.status !== "working" &&
    now - task.updatedAt < maxCacheAgeMs;
  // Custom agents and unassigned drafts have no logo, so they keep their text.
  const markedProvider = task.provider && hasProviderMark(task.provider) ? task.provider : null;
  const agentLabel = markedProvider ? (cli ? "CLI" : "") : taskAgent(task) + (cli ? " CLI" : "");
  const mergeLabel = workspace?.merged ? "Worktree merged" : "Worktree";
  const branchIndicator = workspace && workspace.merged !== null && (
    <span
      className={styles.taskBranch}
      data-merged={workspace.merged}
      role="img"
      aria-label={mergeLabel}
      title={mergeLabel}
    >
      <BranchIcon />
    </span>
  );
  return (
    <button
      type="button"
      className={[styles.taskCard, selected ? styles.selectedCard : "", className ?? ""].join(" ")}
      aria-pressed={selected}
      {...props}
      {...taskIdMenuProps(task.id, props)}
    >
      <span className={styles.taskHeading}>
        <span className={styles.taskTitle} title={task.title}>
          {task.title}
        </span>
        {running && (
          <span
            className={`${styles.pillSpinner} ${styles.taskSpinner}`}
            role="img"
            aria-label="Agent running"
            title="Agent running"
          />
        )}
      </span>
      {task.status === "needs_input" && reason && (
        <span className={styles.reasonPill}>{needsInputLabels[reason]}</span>
      )}
      {waitingFor && (
        <span
          className={styles.readiness}
          data-ready={waitingFor.length === 0 ? "" : undefined}
          title={
            waitingFor.length === 0
              ? "Everything this task depends on is done"
              : `Waiting for ${waitingFor.map(({ title }) => title).join(", ")}`
          }
        >
          {readinessLabel(waitingFor)}
        </span>
      )}
      {workspace?.label && <span className={styles.reasonPill}>{workspace.label}</span>}
      {(showStatus || projectName !== undefined || epicTitle || task.tags.length > 0) && (
        <span className={styles.taskLabels}>
          {showStatus && <StatusBadge status={task.status} />}
          {projectName !== undefined && (
            <span className={styles.taskProject}>
              <span className={styles.taskProjectName}>{projectName}</span>
              {branchIndicator}
            </span>
          )}
          {epicTitle && (
            // The card is a button, so the tag can't be one too. By keyboard, the epic is
            // reached from the task's header.
            <span
              className={`${styles.tag} ${styles.epicTag}`}
              title={`Epic: ${epicTitle}`}
              onContextMenu={(event) => {
                // The keyboard's menu targets the focused card, so this is always the pointer.
                if (task.epicId) openEpicMenu(event, { kind: "epic", id: task.epicId });
              }}
              onClick={(event) => {
                // Shift+click selects cards, even on the tag.
                if (!onOpenEpic || !task.epicId || event.shiftKey) return;
                if (!openInTab(event, { kind: "epic", id: task.epicId })) {
                  if (event.metaKey || event.ctrlKey) return;
                  onOpenEpic(task.epicId);
                }
                event.stopPropagation();
              }}
            >
              <span className={styles.tagText}>{epicTitle}</span>
            </span>
          )}
          {task.tags.map((tag) => (
            <span key={tag} className={styles.tag} title={tag}>
              <span className={styles.tagText}>{tag}</span>
            </span>
          ))}
        </span>
      )}
      {preview && <span className={styles.taskPreview}>{preview}</span>}
      <span className={styles.taskAgent}>
        <span className={styles.taskAgentDetails}>
          {markedProvider && (
            <span
              className={styles.taskProvider}
              role="img"
              aria-label={providerLabels[markedProvider]}
              title={providerLabels[markedProvider]}
            >
              <ProviderMark provider={markedProvider} />
            </span>
          )}
          {(agentLabel || model) && (
            <span className={styles.taskAgentLabel}>
              {agentLabel && (model ? `${agentLabel} · ` : agentLabel)}
              {model && <span className={styles.taskModel}>{model}</span>}
            </span>
          )}
        </span>
        <span className={styles.taskUpdated}>
          {projectName === undefined && branchIndicator}
          {showTerminalIndicator && (
            <span
              className={styles.taskTerminal}
              role="img"
              aria-label="Terminal pane open"
              title="Terminal pane open"
            >
              <TerminalIcon />
            </span>
          )}
          {checkWarmCache && <WarmCacheIndicator taskId={task.id} updatedAt={task.updatedAt} />}
          <time
            dateTime={new Date(task.updatedAt).toISOString()}
            title={`Last activity ${new Date(task.updatedAt).toLocaleString()}`}
          >
            {formatAgo(task.updatedAt, now)}
          </time>
        </span>
      </span>
    </button>
  );
}

function WarmCacheIndicator({ taskId, updatedAt }: { taskId: string; updatedAt: number }) {
  const cache = useResumeEstimate(taskId, updatedAt, "claude")?.cache;
  const expiresAt =
    cache && "recacheTokens" in cache && cache.recacheTokens > 0 ? cache.expiresAt : null;
  const [expiredAt, setExpiredAt] = useState<number | null>(null);

  useEffect(() => {
    if (expiresAt === null || expiresAt <= Date.now()) return;
    const timer = window.setTimeout(() => setExpiredAt(expiresAt), expiresAt - Date.now());
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  if (expiresAt === null || expiresAt === expiredAt || expiresAt <= Date.now()) return null;
  return (
    <span
      className={styles.taskFlame}
      role="img"
      aria-label="Warm cache"
      title="Prompt cache is estimated to be warm"
    >
      <FireIcon />
    </span>
  );
}

/** The current time, refreshed often enough to keep "5m ago" labels current. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  return now;
}
