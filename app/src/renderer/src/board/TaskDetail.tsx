import { MAX_CITATIONS } from "#api";
import type { SwitchContext } from "#api";
import {
  agentProviderSchema,
  GENERAL_PROJECT_ID,
  type AgentProvider,
  type ButtonAction,
  type Project,
  type Run,
  type Task,
  type TaskStatus,
} from "#schema";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import styles from "../App.module.css";
import { useOpenInTab } from "./open-reference";
import { switchTargets } from "../../../shared/agent-switch";
import { claudeModelVersion, recachesOnEffortChange } from "../../../shared/claude-models";
import { resolveColumn } from "../../../shared/board-layout";
import type { DelegateEpic } from "../../../shared/delegation";
import type { BoardState } from "./use-board";
import { dialogOpen, hasCommand, isFocusInput } from "./shortcuts";
import { taskButtons, type TaskButton } from "./task-buttons";
import type { AgentDraft } from "./task-draft";
import { draftTitle, followTask, promptDraftFor, saveTaskEdits } from "./task-edits";
import { cachedCatalog, catalogModelLabel, defaultEffort, selectedModel } from "./agent-catalog";
import { useAgentCatalog } from "./use-agent-catalog";
import { preferredPermissionMode, visibleModes } from "./agent-visibility";
import {
  canSaveTaskEdits,
  earlyStartWarning,
  errorMessage,
  needsInputLabels,
  providerLabels,
  isExternalRun,
  titleFromPrompt,
} from "./task-display";
import { formatDuration, fullTime, shortTime } from "./activity-events";
import { TaskActivity, type ContextUsage } from "./TaskActivity";
import type { TaskFilePreview } from "./links";
import { CopyReferenceButton } from "./CopyReferenceButton";
import { StatusBadge } from "./StatusBadge";
import { ReferenceText, TaskLink } from "./TaskReferences";
import { StatusMenu } from "./StatusMenu";
import { useTaskIdMenuProps } from "./TaskIdMenu";
import { MoreIcon, OpenInNewIcon } from "./icons";
import { AgentFields, RefreshModelsButton } from "./TaskFields";
import { Modal } from "./Modal";
import { TaskTitle } from "./TaskTitle";
import { TagFields } from "./TaskTags";
import { AgentSummary, StopButton, TaskReply } from "./TaskReply";
import { focusCitation } from "./Citations";
import { EffortChangeNotice, ResumeGauge, useResumeEstimate } from "./ResumeGauge";
import { SwitchContextFields, SwitchContextLine, useSwitchOptions } from "./SwitchContext";
import { api } from "../api";
import { sideQuestion } from "../../../shared/side-chats";
import { formatTaskReference } from "../../../shared/task-references";
import { PromptInput } from "./PromptInput";
import {
  compactCommand,
  delegateCommand,
  sideQuestionCommand,
  epicCommand,
  toggleWorktreeCommand,
  type PromptCommand,
} from "./prompt-shortcuts";
import { EpicPicker } from "./EpicPicker";
import {
  saveTaskWorktree,
  useTaskChanges,
  useTaskWorkspace,
  useWorktreeDefault,
} from "./use-workspaces";
import {
  BranchChanges,
  ConflictWarning,
  WorktreeButton,
  WorktreeLabel,
  WorktreeStatus,
} from "./Worktree";
import { isMerging, isMergeable, discardWarning, discardsWork } from "./workspace-display";
import { editedEpic, type ComposerDraft, type ComposerEpic } from "./composer-draft";
import { PrerequisitesField } from "./PrerequisitesField";
import { DelegateDialog, delegateDirections } from "./DelegateDialog";
import { AttachmentList, useImageAttachments } from "./Attachments";
import type { Upload } from "./image-attachments";
import { useForkCommand } from "./fork-task";
import { hasReplyContent } from "./reply-draft";
import { useReplyDraft } from "./use-reply-draft";
import { useSideChats } from "./use-side-chats";
import {
  PermissionModePicker,
  TaskPermissionStatus,
  executionModeControl,
  questionHeadline,
  reserveModeShortcut,
  useTaskExecution,
} from "./TaskPermissions";
import {
  isModeShortcut,
  nextPermissionMode,
  permissionModes,
} from "../../../shared/permission-modes";
import { columnMoveOutcome, statusOutcome, taskToast } from "../toasts/task-toasts";
import { ToastPublisher } from "../toasts/use-toasts";
import detail from "./TaskDetail.module.css";

export type TaskDetailCloseReason = "saved" | "done" | "archived";

const noPrerequisites: readonly string[] = [];

export function TaskDetail({
  task,
  project,
  board,
  active = true,
  hasShortcutFocus,
  onClose,
  confirmArchiveWorkspace,
  onOpenProject,
  onOpenEpic,
  onDirtyChange,
  onOpenDiff,
  onOpenFile,
  onOpenInTab,
}: {
  task: Task;
  project: Project | undefined;
  board: BoardState;
  active?: boolean;
  hasShortcutFocus?: () => boolean;
  onClose: (reason: TaskDetailCloseReason) => void;
  confirmArchiveWorkspace?: (() => boolean) | undefined;
  onOpenProject: () => void;
  onOpenEpic: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onOpenFile: (preview: TaskFilePreview) => void;
  onOpenDiff?: (() => void) | undefined;
  /** Opens the task in a new workspace tab. */
  onOpenInTab?: (() => void) | undefined;
}) {
  const [draft, setDraft] = useState(promptDraftFor(task));
  const execution = useTaskExecution(task.id, active);
  const epicMenuProps = useTaskIdMenuProps("epic");
  // A mode picked for an unsaved agent; it is applied once that agent is saved.
  const [draftMode, setDraftMode] = useState<{ provider: string; mode: string } | null>(null);
  const [title, setTitle] = useState(task.title);
  // The title being typed while a started task is renamed in place.
  const [rename, setRename] = useState<string | null>(null);
  const [addingTag, setAddingTag] = useState(false);
  // Saved as the user types, so closing the task never discards it.
  const { draft: replyDraft, update: updateReply } = useReplyDraft(task.id);
  const {
    body: reply,
    attachments: replyImages,
    comments: replyComments,
    citations: replyCitations,
  } = replyDraft;
  const sending = useRef(false);
  // State, not a ref: an effect left from an earlier render would see it beside an older task and
  // worktree, and clear it before the task is done.
  const [finishingWorktree, setFinishingWorktree] = useState(false);
  const [compactionPending, setCompactionPending] = useState(false);
  // The directions the /delegate dialog opens with, or null while it is closed.
  const [delegating, setDelegating] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [editing, setEditing] = useState(false);
  const openInTab = useOpenInTab();
  // The epic picked in the edit dialog, or null for none. Undefined keeps the task's own epic.
  const [epicChoice, setEpicChoice] = useState<ComposerEpic | null>();
  // The tasks picked in the edit dialog to finish before this one. Undefined keeps the saved ones.
  const [prerequisiteChoice, setPrerequisiteChoice] = useState<string[]>();
  const epicButton = useRef<HTMLButtonElement>(null);
  const archiveButton = useRef<HTMLButtonElement>(null);
  const projectFieldId = useId();
  // The agent, model, and effort being picked in the agent dialog, saved together.
  const [agentDraft, setAgentDraft] = useState<ComposerDraft | null>(null);
  // How to carry the context to another model or agent. It's for one of them, so picking a
  // different one goes back to what the settings preselect.
  const [switchChoice, setSwitchChoice] = useState<{
    target: string;
    context: SwitchContext;
  } | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const epic = board.epics.find((item) => item.id === task.epicId);
  const publishToast = useContext(ToastPublisher);
  const [resolvingCheck, setResolvingCheck] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const root = useRef<HTMLElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  /** The task these edits started from: the last one received or autosaved. */
  const previousTask = useRef(task);
  const autosaving = useRef(Promise.resolve(true));
  const [autosaveFailed, setAutosaveFailed] = useState(false);
  const autosaveError = useRef<string | null>(null);
  // Refs, since a save queued behind another was given edits from before that one finished.
  const savedImages = useRef(new Set<string>());
  const createdEpic = useRef<ComposerEpic | null>(null);
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const [runHistory, setRunHistory] = useState<{ taskId: string; runs: Run[] } | null>(null);
  const runs = runHistory?.taskId === task.id ? runHistory.runs : undefined;
  const hasStarted = runs?.some((run) => run.timing.startedAt !== null);
  /** Runs with their own model or effort, such as to resolve a merge, which the task doesn't keep. */
  const [oneOffRuns, setOneOffRuns] = useState<ReadonlySet<string | null>>(new Set());
  const workStarted = task.status === "working" || hasStarted !== false;
  const isDraft = task.status === "draft";
  // A stopped task returns to Draft with its conversation intact, so it continues by reply.
  const stopped = isDraft && hasStarted === true;
  const editableDraft = isDraft && !stopped;
  const [promptImages, setPromptImages] = useState<Upload[]>([]);
  const [originalImageCount, setOriginalImageCount] = useState(0);
  const images = useImageAttachments(
    originalImageCount + promptImages.length,
    (upload) => setPromptImages((current) => [...current, upload]),
    board.busy || !editableDraft,
  );
  const canEdit = task.status !== "working" && task.status !== "queued";
  // Its buttons save an edited draft first, so they follow the project it is moving to.
  const layout = board.layoutFor(draft.projectId);
  const column = resolveColumn(layout, task);
  const canChangePreferences = canEdit || !workStarted;
  const canComplete =
    isDraft || task.status === "pending_approval" || task.status === "needs_input";
  const { state: workspace, setState: setWorkspace } = useTaskWorkspace(task.id, active);
  const { changes, setChanges } = useTaskChanges(
    task.id,
    `${task.updatedAt}:${workspace?.phase ?? ""}`,
    active,
  );
  const worktreeDefault = useWorktreeDefault(task.projectId);
  const merging = isMerging(workspace);
  const mergeable = isMergeable(task, workspace);
  // A live run waiting on a permission can't merge yet, so finishing it would leave its changes on
  // their branch. Only the task actions menu offers that.
  const leavesUnmerged =
    canComplete && !mergeable && workspace?.phase === "ready" && workspace.unmerged;
  const offersFinish = canComplete && !leavesUnmerged;
  const offersMerge =
    !merging &&
    workspace?.unmerged === true &&
    ((canComplete && mergeable) || task.status === "done");
  const buttons = taskButtons(layout, task, {
    canFinish: offersFinish,
    canMerge: offersMerge || (merging && workspace?.unmerged === true),
    answering: Boolean(execution.answering),
  });
  // A column without buttons leaves the shortcut to merging or marking the task done.
  const hasMain = !task.conversation && column.buttons.length > 0;
  const mainAction = buttons.find(({ main }) => main);
  const runButton = buttons.find(({ action }) => action === "run");
  const finishButton = offersFinish ? buttons.find(({ action }) => action === "finish") : undefined;
  const mergeButton = buttons.find(({ action }) => action === "merge");
  // Saved work can always be merged here, even from a column without a button for it.
  const offersOwnMerge = offersFinish && !mergeButton && mergeable && workspace?.unmerged === true;
  const provider = draft.provider
    ? agentProviderSchema.parse(draft.provider)
    : board.defaults.provider;
  const lastRun = runs?.at(-1);
  const resumeProvider = lastRun?.provider ?? provider;
  const hasCompactSession =
    Boolean(lastRun?.sessionId) &&
    (lastRun?.provider === "claude" || lastRun?.provider === "codex");
  const canCompact =
    hasCompactSession && canEdit && !execution.state?.runId && !execution.state?.requests.length;
  const canDelegate = !editableDraft && !task.conversation;
  const resumeEstimate = useResumeEstimate(
    task.id,
    task.updatedAt,
    active &&
      canEdit &&
      !editableDraft &&
      !compactionPending &&
      !execution.state?.runId &&
      (resumeProvider === "claude" || resumeProvider === "codex")
      ? resumeProvider
      : null,
  );
  const resumeDescription = useId();
  const gaugeByRetry = task.status === "needs_input" && runButton && resumeEstimate?.retryResumes;
  const resumeGauge = resumeEstimate && (
    <ResumeGauge id={resumeDescription} cache={resumeEstimate.cache} />
  );
  const modeMatchesAgent =
    !draft.provider || !execution.state || draft.provider === execution.state.provider;
  const pendingMode = !modeMatchesAgent && draftMode?.provider === provider ? draftMode.mode : null;
  const chosenEpic = editedEpic(task, board.epics, draft.projectId, epicChoice);
  const epicDirty = chosenEpic ? chosenEpic.id !== task.epicId : Boolean(task.epicId);
  // The other project's tasks can't be finished first, so moving the task drops them.
  const prerequisitesDirty =
    draft.projectId === task.projectId &&
    prerequisiteChoice !== undefined &&
    JSON.stringify(prerequisiteChoice) !== JSON.stringify(task.dependsOn ?? []);
  const waitingFor = board.waitingFor.get(task.id);
  const titleDirty = (editableDraft ? draftTitle(task, title, draft.body) : title) !== task.title;
  const editsDirty =
    titleDirty ||
    epicDirty ||
    prerequisitesDirty ||
    JSON.stringify(draft) !== JSON.stringify(promptDraftFor(task)) ||
    (editableDraft && (promptImages.length > 0 || images.uploading)) ||
    pendingMode !== null;
  const renameDirty = rename !== null && rename.trim() !== "" && rename.trim() !== task.title;
  // Drafts save themselves, so leaving one loses only an image still being read or a failed save.
  const losesEdits = editableDraft
    ? images.uploading || (autosaveFailed && editsDirty)
    : editsDirty || renameDirty;
  const contentDirty = title !== task.title || draft.body !== task.body;
  const projectDirty = draft.projectId !== task.projectId;
  const preferencesDirty =
    projectDirty ||
    draft.provider !== (task.provider ?? "") ||
    draft.model !== (task.model ?? "") ||
    draft.effortLevel !== (task.effortLevel ?? "");
  const turnLock = canChangePreferences ? undefined : "Wait for the current turn to finish.";
  // An agent that can't take a task over can still keep one it was already working on.
  const movableTo =
    workStarted && lastRun
      ? [...(task.conversation ? [] : switchTargets), lastRun.provider]
      : undefined;
  const promptRules = {
    // Once another project is picked, an epic chosen there must not lock it.
    projectLocked:
      task.epicId && chosenEpic && !projectDirty
        ? "Remove this task from its epic to change its project."
        : workStarted
          ? hasStarted === undefined
            ? "Checking task history…"
            : "Project is fixed once work starts."
          : undefined,
    movableTo,
    modelLocked: hasStarted === undefined ? "Checking task history…" : turnLock,
    effortLocked: turnLock,
    inheritDefaults: isDraft && !workStarted,
  };
  // The header names the picked project, so an epic from the saved one doesn't belong beside it.
  const shownEpic = projectDirty ? undefined : epic;
  const epicsShown = draft.projectId !== GENERAL_PROJECT_ID;
  // Outside Git, a project that defaults to worktrees can still turn them off here.
  const worktreeShown = Boolean(
    workspace &&
    worktreeDefault &&
    (worktreeDefault.git || worktreeDefault.enabled || workspace.worktree) &&
    !projectDirty,
  );
  const worktreeToggles = worktreeShown && Boolean(worktreeDefault?.git || workspace?.worktree);
  // Like the button beside it, /worktree saves the task's choice at once instead of in the draft.
  const worktreeCommands: PromptCommand[] =
    workspace && worktreeToggles
      ? [
          {
            ...toggleWorktreeCommand(workspace.worktree),
            apply: (next) => {
              void changeWorktree(!workspace.worktree);
              return next;
            },
          },
        ]
      : [];
  const sideChats = useSideChats(task.id, active, lastRun, board.defaults);
  const { command: forkCommand, setPoint: setForkPoint } = useForkCommand(
    task.id,
    Boolean(execution.answering),
  );
  // /compact runs at once from the reply, the same as sending it on its own.
  const replyRules = {
    ...promptRules,
    commands: [
      ...(lastRun && lastRun.provider !== "antigravity" ? [sideQuestionCommand] : []),
      ...(canCompact && !compactionPending
        ? [
            {
              ...compactCommand,
              apply: (next: ComposerDraft) => {
                void compactContext();
                return next;
              },
            },
          ]
        : []),
      ...(forkCommand ? [forkCommand] : []),
      ...(canDelegate
        ? [
            {
              ...delegateCommand,
              apply: (next: ComposerDraft) => {
                setDelegating(next.body.trim());
                return next;
              },
            },
          ]
        : []),
    ],
  };
  const valid = Boolean(title.trim() || titleFromPrompt(draft.body)) && Boolean(draft.body.trim());
  // While a turn runs or waits in the queue, only the title and epic can change.
  const savable = (next: ComposerDraft) =>
    canSaveTaskEdits(task, { title, body: next.body }) &&
    (canEdit || JSON.stringify(next) === JSON.stringify(promptDraftFor(task)));
  const canSaveEdits = savable(draft);
  const canSaveAndClose =
    !board.busy && !images.uploading && (editableDraft || !editsDirty || canSaveEdits);
  const canFinish =
    offersFinish && !board.busy && Boolean(workspace) && !merging && !finishing && !editsDirty;
  const catalog = useAgentCatalog(provider).catalog;
  // Until a changed agent is saved, Shift+Tab and the picker choose among its modes locally.
  function cycleMode(event: ReactKeyboardEvent) {
    if (reserveModeShortcut(event)) rotateMode();
  }
  const draftModeValue = pendingMode ?? preferredPermissionMode(board.visibility, provider);
  const draftModes = visibleModes(board.visibility, provider, permissionModes(provider), [
    draftModeValue,
  ]);
  function rotateMode() {
    if (modeMatchesAgent) {
      execution.rotate();
      return;
    }
    const next = nextPermissionMode(draftModes, draftModeValue);
    if (next) setDraftMode({ provider, mode: next });
  }
  const modeControl = modeMatchesAgent
    ? executionModeControl(execution, cycleMode)
    : {
        modes: draftModes,
        value: draftModeValue,
        disabled: board.busy,
        onChange: (mode: string) => setDraftMode({ provider, mode }),
        onKeyDown: cycleMode,
      };
  // Unstarted drafts fill an unset agent, model, and effort from the app defaults when
  // queued; an explicit agent still takes the default model and effort if it matches.
  const queuedDefaults = editableDraft && provider === board.defaults.provider;
  const model = draft.model || (queuedDefaults ? board.defaults.model : null);
  const modelLabel = catalogModelLabel(catalog, model) ?? "CLI default";
  const effortLabel =
    draft.effortLevel ||
    (queuedDefaults && board.defaults.effortLevel) ||
    defaultEffort(catalog, model) ||
    "default effort";

  // A turn in a terminal can only be stopped there.
  const canInterrupt =
    task.status === "working" &&
    hasStarted === true &&
    !isExternalRun(lastRun) &&
    !task.conversation;
  const turnActive = canInterrupt || Boolean(execution.state?.runId);
  /** The last turn that ran as the task itself was set. */
  const usualRun = runs?.filter((run) => !oneOffRuns.has(run.id)).at(-1);
  const lastModel = usualRun && usualRun.model !== "cli-default" ? usualRun.model : null;
  /** Whether a started task would leave its last turn's model or agent, and so its prompt cache. */
  function leavesLastModel(next: AgentDraft): boolean {
    if (!hasStarted || !lastRun || task.conversation) return false;
    if (next.provider !== lastRun.provider) return true;
    const models = cachedCatalog(lastRun.provider);
    return catalogModelLabel(models, next.model || null) !== catalogModelLabel(models, lastModel);
  }
  /**
   * Moving a started task to another agent saves the exact model rather than its default, so the
   * cache of a session it returns to is recognized as that model's.
   */
  function exactAgent<Draft extends AgentDraft>(next: Draft): Draft {
    if (!hasStarted || !next.provider || next.provider === task.provider || next.model.trim())
      return next;
    const models = cachedCatalog(agentProviderSchema.parse(next.provider));
    return { ...next, model: selectedModel(models, null)?.id ?? "" };
  }
  const nextAgent = exactAgent(agentDraft ?? draft);
  const switching = leavesLastModel(nextAgent);
  const nextProvider = agentProviderSchema.parse(nextAgent.provider || provider);
  const nextCatalog = useAgentCatalog(nextProvider).catalog;
  const switchTarget = `${nextAgent.provider}:${nextAgent.model}`;
  const switchOptions = useSwitchOptions(
    active && switching && task.status !== "queued"
      ? {
          taskId: task.id,
          provider: nextProvider,
          model: nextAgent.model.trim() || null,
          defaultModel: selectedModel(nextCatalog, null)?.id ?? null,
        }
      : null,
    task.updatedAt,
  );
  const switchContext =
    (switchChoice?.target === switchTarget ? switchChoice.context : null) ??
    switchOptions?.saved ??
    switchOptions?.preselected ??
    null;
  const contextDirty =
    switching && switchContext !== null && switchContext !== switchOptions?.saved;
  const switchProps = {
    options: switchOptions,
    value: switchContext,
    from: lastRun?.provider ?? provider,
    to: nextProvider,
    disabled: board.busy,
  };
  const pickContext = (context: SwitchContext) =>
    setSwitchChoice({ target: switchTarget, context });

  /** Saves a choice made after the switch itself was saved, so any way of continuing uses it. */
  async function changeSavedContext(context: SwitchContext) {
    pickContext(context);
    if (!switchOptions?.saved) return;
    setError(null);
    try {
      await board.updateTask({ id: task.id, context });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  function agentNotice(next: AgentDraft) {
    if (switching) return <SwitchContextFields {...switchProps} onChange={pickContext} />;
    const effortOf = (level: string | null) =>
      level || defaultEffort(cachedCatalog("claude"), lastModel);
    if (
      !hasStarted ||
      lastRun?.provider !== "claude" ||
      !lastModel ||
      !recachesOnEffortChange(lastModel) ||
      effortOf(next.effortLevel) === effortOf(usualRun?.effort.level ?? null)
    )
      return null;
    return (
      <EffortChangeNotice
        model={claudeModelVersion(lastModel)?.label ?? lastModel}
        cache={resumeEstimate?.cache ?? null}
      />
    );
  }

  /** Saves the agent dialog on a started task, stopping a turn that is still running. */
  async function saveAgent(next: ComposerDraft) {
    if (board.busy) return;
    setError(null);
    try {
      const saved = promptDraftFor(
        await board.updateTask({
          id: task.id,
          ...agentInput(exactAgent(next)),
          ...(contextDirty && { context: switchContext }),
          ...(turnActive && { interrupt: true }),
        }),
      );
      setDraft((current) => ({
        ...current,
        provider: saved.provider,
        model: saved.model,
        effortLevel: saved.effortLevel,
      }));
      setDraftMode(null);
      setAgentDraft(null);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void api.call("runs.list", { taskId: task.id }).then(
      ({ runs }) => {
        if (!cancelled) setRunHistory({ taskId: task.id, runs });
      },
      (reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [task.id, task.updatedAt, active]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    // Only the latest runs matter, so the latest events are enough.
    void api.call("events.list", { taskId: task.id, order: "desc", limit: 500 }).then(
      ({ events }) => {
        const started = events.filter(({ kind, data }) => kind === "run.started" && data["turn"]);
        if (!cancelled) setOneOffRuns(new Set(started.map(({ runId }) => runId)));
      },
      () => {}, // Without them, the last run is compared with.
    );
    return () => {
      cancelled = true;
    };
  }, [task.id, task.updatedAt, active]);

  useEffect(() => {
    onDirtyChange(losesEdits);
    return () => onDirtyChange(false);
  }, [losesEdits, onDirtyChange]);

  /**
   * Saves a draft's edits. Attached images are saved only on `leaving`, since they can't be
   * removed after that. Saves run one at a time, each against the result of the last.
   */
  function autosave(leaving: boolean): Promise<boolean> {
    const edits = {
      title,
      draft,
      images: leaving ? promptImages : [],
      epic: epicDirty ? (chosenEpic ?? null) : undefined,
      dependsOn: prerequisitesDirty ? prerequisiteChoice : undefined,
      mode: pendingMode,
    };
    autosaving.current = autosaving.current.then(async () => {
      try {
        await board.autosaveTask(
          () => {
            const images = edits.images.filter(({ id }) => !savedImages.current.has(id));
            const created = createdEpic.current;
            const epic =
              edits.epic &&
              !edits.epic.id &&
              created?.projectId === edits.epic.projectId &&
              created.title === edits.epic.title
                ? created
                : edits.epic;
            return saveTaskEdits(
              api,
              previousTask.current,
              { ...edits, images, epic },
              {
                imagesSaved() {
                  for (const { id } of images) savedImages.current.add(id);
                  setPromptImages((current) =>
                    current.filter(({ id }) => !savedImages.current.has(id)),
                  );
                },
                epicCreated(epic) {
                  createdEpic.current = epic;
                  setEpicChoice(epic);
                },
              },
            );
          },
          (saved) => {
            previousTask.current = saved;
          },
        );
        setAutosaveFailed(false);
        // Leaves an error from anything else on screen.
        const failure = autosaveError.current;
        setError((current) => (current === failure ? null : current));
        return true;
      } catch (reason) {
        autosaveError.current = errorMessage(reason);
        setAutosaveFailed(true);
        setError(autosaveError.current);
        return false;
      }
    });
    return autosaving.current;
  }

  const autosaveEdits = useEffectEvent(() => void autosave(false));
  // The edit dialog has its own Save changes button; closing it leaves its edits to this.
  const autosaves = editableDraft && editsDirty && !editing && !board.busy;
  useEffect(() => {
    if (!autosaves) return;
    const timer = setTimeout(() => autosaveEdits(), 1_000);
    return () => clearTimeout(timer);
  }, [autosaves, title, draft, epicChoice, prerequisiteChoice, draftMode]);

  const saveOnLeave = useEffectEvent(() => {
    // After a failed save, the user has already been asked whether to discard the edits.
    if (!editableDraft || !editsDirty || autosaveFailed) return;
    void autosave(true).then((saved) => {
      if (!saved)
        publishToast?.({
          kind: "draftSaveFailed",
          message: `Could not save your changes to ${task.title}`,
          taskId: task.id,
          attention: true,
        });
    });
  });
  useEffect(() => {
    const leave = () => saveOnLeave();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, []);
  // A hidden workspace stays mounted, and its task can be queued from the board.
  useEffect(() => {
    if (!active) saveOnLeave();
  }, [active]);

  useEffect(() => {
    if (!finishingWorktree) return;
    // The task status can arrive separately from workspace state.
    if (task.status === "done") {
      setFinishingWorktree(false);
      onClose("done");
    } else if (!merging && workspace?.phase !== "merged") {
      setFinishingWorktree(false);
    }
  }, [finishingWorktree, task.status, workspace, merging, onClose]);

  // Follow external updates until the user has started editing this task.
  useEffect(() => {
    const previous = previousTask.current;
    // An autosave can finish before the board shows its result.
    if (previous === task || task.updatedAt < previous.updatedAt) return;
    previousTask.current = task;
    // Separate from the draft, so saving other edits never undoes a rename.
    if (title === previous.title) setTitle(task.title);
    // This includes the exact model a run records; keeping the old alias would save it as a switch.
    const next = followTask(draft, previous, task);
    if (JSON.stringify(next) !== JSON.stringify(draft)) setDraft(next);
  }, [task, draft, title]);

  useEffect(() => {
    if (!actionsOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !actions.current?.contains(event.target))
        setActionsOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [actionsOpen]);

  /** Starting a task before its prerequisites are done is allowed, but rarely meant. */
  function confirmEarlyStart(): boolean {
    const warning = earlyStartWarning([task], board.waitingFor);
    return !warning || window.confirm(`${warning}\n\nStart it anyway?`);
  }

  async function save(status?: TaskStatus, next: ComposerDraft = draft): Promise<boolean> {
    if (board.busy || images.uploading || !(status ? canEdit && valid : savable(next)))
      return false;
    if (status === "queued" && !confirmEarlyStart()) return false;
    await autosaving.current;
    setError(null);
    const mode = pendingMode;
    try {
      // A task can't change projects while it is in an epic.
      const leavesFirst = Boolean(task.epicId) && next.projectId !== task.projectId;
      if (leavesFirst) await board.setTaskEpic({ taskId: task.id, epicId: null });
      const saved = await board.updateTask({
        id: task.id,
        title: title.trim() || titleFromPrompt(next.body),
        ...(canEdit && {
          body: next.body,
          projectId: next.projectId,
          ...agentInput(exactAgent(next)),
          ...(contextDirty && { context: switchContext }),
        }),
        ...(prerequisitesDirty && { dependsOn: prerequisiteChoice }),
        ...(editableDraft && promptImages.length > 0 && { attachments: promptImages }),
        // Queue only after the epic and mode are saved, so a failure leaves the task a draft.
        ...(status && !mode && !epicDirty && { status }),
      });
      setDraft(promptDraftFor(saved));
      setPromptImages([]);
      setAutosaveFailed(false);
      setTitle(saved.title);
      if (epicDirty && (chosenEpic || !leavesFirst)) await saveEpic();
      setEpicChoice(undefined);
      setPrerequisiteChoice(undefined);
      setEditing(false);
      setAgentDraft(null);
      let result = saved;
      if (mode) {
        if (!(await execution.change("mode", mode))) return false;
        setDraftMode(null);
      }
      if (status && (mode || epicDirty)) result = await board.updateTask({ id: task.id, status });
      if (status) notifyStatus(result);
      return true;
    } catch (reason) {
      setError(errorMessage(reason));
      return false;
    }
  }

  /** Runs after the task's project is saved, since its epic must be in the same one. */
  async function saveEpic() {
    let epicId = chosenEpic?.id ?? null;
    if (chosenEpic && !epicId) {
      const { projectId, title } = chosenEpic;
      epicId = (await board.createEpic({ projectId, title, body: "" })).id;
      // Epics can't be deleted, so trying again must reuse this one.
      setEpicChoice({ projectId, id: epicId, title });
    }
    await board.setTaskEpic({ taskId: task.id, epicId });
  }

  function replyExtras() {
    return {
      ...(replyImages.length > 0 && { attachments: replyImages }),
      ...(replyComments.length > 0 && { comments: replyComments }),
      ...(replyCitations.length > 0 && { citations: replyCitations }),
    };
  }
  /**
   * Text typed, images attached, and comments or citations added or edited while the reply was sending stay
   * for the next one.
   */
  function clearSent(includingExtras: boolean) {
    const sent = new Set(includingExtras ? replyImages.map((image) => image.id) : []);
    const sentComments = new Map(
      includingExtras ? replyComments.map(({ id, text }) => [id, text]) : [],
    );
    const sentCitations = new Map(
      includingExtras ? replyCitations.map(({ id, comment }) => [id, comment]) : [],
    );
    updateReply((current) => ({
      body: current.body === reply ? "" : current.body,
      attachments: current.attachments.filter((image) => !sent.has(image.id)),
      comments: current.comments.filter(({ id, text }) => sentComments.get(id) !== text),
      citations: current.citations.filter(
        ({ id, comment }) => !sentCitations.has(id) || sentCitations.get(id) !== comment,
      ),
    }));
  }

  async function compactContext(fromReply = false) {
    if (compactionPending || sending.current || board.busy || merging) return;
    if (!canCompact) {
      setError(
        hasCompactSession
          ? "Wait until the task is idle to compact its context."
          : "Context compaction needs an existing Codex or Claude session.",
      );
      return;
    }
    setError(null);
    setCompactionPending(true);
    try {
      await window.bottleneck.compactContext(task.id);
      if (fromReply) clearSent(false);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setCompactionPending(false);
    }
  }

  /** Saves an agent or mode picked for the next turn, before it is requested. */
  async function saveAgentChanges(): Promise<boolean> {
    if (preferencesDirty) {
      if (!canChangePreferences)
        throw new Error("Wait for the current turn to finish before saving agent changes.");
      const saved = await board.updateTask({
        id: task.id,
        projectId: draft.projectId,
        ...agentInput(exactAgent(draft)),
        ...(contextDirty && { context: switchContext }),
      });
      setDraft(promptDraftFor(saved));
    }
    if (pendingMode) {
      if (!(await execution.change("mode", pendingMode))) return false;
      setDraftMode(null);
    }
    return true;
  }

  async function delegate(epic: DelegateEpic, message: string) {
    if (!(await saveAgentChanges())) throw new Error("Could not change the permission mode.");
    await window.bottleneck.delegate({ taskId: task.id, epic, message });
    // Images and comments were not part of the request, so they stay for the next reply.
    clearSent(false);
    await board.refresh().catch(() => {});
  }

  async function sendReply() {
    const answering = execution.answering;
    if (board.busy || sending.current || editableDraft) return;
    const question = sideQuestion(reply);
    if (question !== null) {
      sending.current = true;
      setError(null);
      try {
        await sideChats.askFromReply(question);
        // Images and comments stay for the next reply to the task.
        clearSent(false);
      } catch (reason) {
        setError(errorMessage(reason));
      } finally {
        sending.current = false;
      }
      return;
    }
    if (reply.trim().toLowerCase() === "/fork" && !answering) {
      if (forkCommand) {
        setError(null);
        clearSent(false);
        forkCommand.open?.();
      } else {
        setError("No completed response is available to fork.");
      }
      return;
    }
    if (reply.trim() === "/compact" && (!answering || answering.chosenAll)) {
      await compactContext(true);
      return;
    }
    const directions = canDelegate ? delegateDirections(reply) : null;
    if (directions !== null) {
      setDelegating(directions);
      return;
    }
    if (answering) {
      sending.current = true;
      setError(null);
      // With every question answered by a choice, typed text becomes a follow-up instead.
      const followUp = answering.chosenAll ? reply.trim() : "";
      try {
        if (!(await answering.answer(followUp ? "" : reply))) return;
        if (followUp) await board.respondTask({ id: task.id, message: followUp, ...replyExtras() });
        clearSent(Boolean(followUp));
      } catch (reason) {
        setError(errorMessage(reason));
      } finally {
        sending.current = false;
      }
      return;
    }
    if (!hasReplyContent(replyDraft)) return;
    if (contentDirty) {
      setError("Save your task changes before sending a reply.");
      return;
    }
    sending.current = true;
    setError(null);
    try {
      if (!(await saveAgentChanges())) return;
      await board.respondTask({ id: task.id, message: reply.trim(), ...replyExtras() });
      clearSent(true);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      sending.current = false;
    }
  }

  function notifyStatus(saved: Task, retry = false) {
    const outcome = statusOutcome(task, saved, retry);
    if (outcome) publishToast?.(taskToast(outcome));
  }

  async function changeStatus(
    status: TaskStatus,
    { needsInputReason, retry }: { needsInputReason?: "question"; retry?: boolean } = {},
  ) {
    if (status === "done" && discardsWork(task, workspace) && !window.confirm(discardWarning))
      return;
    setError(null);
    if (status === "done") setFinishingWorktree(false);
    try {
      const saved = await board.updateTask({
        id: task.id,
        status,
        ...(needsInputReason && { needsInputReason }),
      });
      notifyStatus(saved, retry);
      if (status === "done") onClose("done");
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  /** Merges without a button for it. The task stays open for review, unless nothing had changed. */
  async function merge(closeWhenDone = false) {
    setError(null);
    setFinishing(true);
    try {
      const next = await board.mergeTask(task);
      setFinishingWorktree(next.phase === "merged" || (closeWhenDone && isMerging(next)));
      setWorkspace(next);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setFinishing(false);
    }
  }
  async function resolveCheck(action: "fix" | "dismiss") {
    setError(null);
    setResolvingCheck(true);
    try {
      setWorkspace(await api.call("tasks.resolveCheck", { id: task.id, action }));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setResolvingCheck(false);
    }
  }
  /** The next step for a task whose column has no button for it: merges it, or marks it done. */
  function finish() {
    if (canFinish) void (offersOwnMerge ? merge(true) : markDone());
  }
  const markDone = () =>
    task.conversation ? changeStatus("done") : moveToColumn(layout.landing.done, "finish");

  function canPress({ action }: TaskButton) {
    if (board.busy || merging || finishing) return false;
    // A draft's edits are saved first. Elsewhere they have their own Save changes button.
    if (editableDraft ? !canSaveAndClose : editsDirty) return false;
    if (action === "run") return (!editableDraft || valid) && !execution.state?.requests.length;
    return action !== "finish" || Boolean(workspace);
  }

  async function saveEdits(): Promise<boolean> {
    if (!editsDirty) return autosaving.current.then(() => true);
    return editableDraft ? autosave(true) : save();
  }

  /** Merges the task, runs its agent, and so on, and moves it to the button's column. */
  async function press(button: TaskButton) {
    if (!canPress(button)) return;
    if (button.action === "run" && !confirmEarlyStart()) return;
    setFinishing(true);
    try {
      if (await saveEdits()) await moveToColumn(button.to, button.action);
    } finally {
      setFinishing(false);
    }
  }

  /** Without an action, the task does what the column does when a card arrives. */
  async function moveToColumn(columnId: string, action?: ButtonAction) {
    setError(null);
    try {
      const moved = await board.moveTask(task, columnId, false, action);
      if (!moved) return;
      if (moved.workspace) {
        // Closes this if the merge also marks the task done.
        setFinishingWorktree(isMerging(moved.workspace));
        setWorkspace(moved.workspace);
      } else {
        const outcome = columnMoveOutcome(layout, task, moved.task);
        if (outcome) publishToast?.(taskToast(outcome));
      }
      if (moved.task.status === "done" && task.status !== "done") onClose("done");
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function changeWorktree(worktree: boolean) {
    setError(null);
    try {
      await saveTaskWorktree(task.projectId, task.id, worktree);
      if (workspace) setWorkspace({ ...workspace, worktree });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  /** Like tags, a new title saves at once, in any status. A failed save keeps the typed title. */
  async function saveRename() {
    if (!renameDirty) {
      setRename(null);
      return;
    }
    setError(null);
    try {
      await board.updateTask({ id: task.id, title: rename.trim() });
      setRename(null);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  /** Tags do not affect the run, so they save at once, in any status. */
  async function changeTags(tags: string[]) {
    setError(null);
    try {
      await board.updateTask({ id: task.id, tags });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function saveAndClose() {
    if (!canSaveAndClose) return;
    if (await saveEdits()) onClose("saved");
  }

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!active || event.defaultPrevented || event.isComposing || dialogOpen()) return;
      if (hasShortcutFocus && !hasShortcutFocus()) return;
      // The title field handles its own keys while a task is renamed.
      if (event.target instanceof Element && event.target.closest("[data-task-rename]")) return;
      // Shift+Tab cycles the task's mode wherever focus is, not only in its prompt.
      if (
        modeControl &&
        isModeShortcut({
          key: event.key,
          shiftKey: event.shiftKey,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          repeat: false,
        })
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) rotateMode();
        return;
      }
      if (
        event.key === "Escape" &&
        event.target instanceof Element &&
        event.target.closest('[data-prompt-shortcuts-open="true"]')
      )
        return;
      if (event.key === "Escape" && actionsOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setActionsOpen(false);
        return;
      }
      if (isFocusInput(event)) {
        const input = root.current?.querySelector<HTMLElement>("textarea:not(:disabled)");
        if (!input) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        input.focus();
        return;
      }
      if (!hasCommand(event)) return;
      const key = event.key.toLowerCase();
      if (key === "enter" && event.shiftKey) {
        if (hasMain ? !mainAction : !offersFinish) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        // Held down, it would go on to press the main button of the task's next column.
        if (event.repeat) return;
        if (mainAction) void press(mainAction);
        else finish();
      } else if (key === "enter") {
        if (editableDraft) {
          event.preventDefault();
          if (runButton) void press(runButton);
          else void save("queued");
        } else if (
          reply.trim() ||
          (execution.answering
            ? execution.answering.chosenAll
            : replyComments.length > 0 || replyCitations.length > 0)
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          void sendReply();
        } else if (task.status === "needs_input" && !execution.state?.requests.length) {
          event.preventDefault();
          if (runButton) void press(runButton);
          else if (!board.busy && !editsDirty) void changeStatus("queued", { retry: true });
        }
      } else if (key === "s") {
        event.preventDefault();
        void saveAndClose();
      }
    };
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  });

  async function archive() {
    if (confirmArchiveWorkspace && !confirmArchiveWorkspace()) return;
    setError(null);
    try {
      // An archived task can't take the edits that leaving it would save.
      if (editableDraft) await saveEdits();
      const archived = await board.archiveTask(task.id);
      publishToast?.(taskToast({ kind: "archived", task: archived, action: "archived" }));
      onClose("archived");
    } catch (reason) {
      setConfirmArchive(false);
      setError(errorMessage(reason));
    }
  }

  // Only one button is highlighted. Writing a reply hands it from the task's next step to Send.
  const replying =
    !editableDraft &&
    (execution.answering
      ? Boolean(reply.trim()) || execution.answering.chosenAll
      : hasReplyContent(replyDraft));
  const next = { "data-next": "", ...(!replying && { className: styles.primary }) };

  const columnButtons = buttons.map((button, index) => (
    <button
      key={index}
      type="button"
      {...(button.main && next)}
      title={button.description}
      disabled={!canPress(button)}
      aria-describedby={gaugeByRetry && button === runButton ? resumeDescription : undefined}
      onClick={() => void press(button)}
    >
      {merging && button === mergeButton ? "Merging…" : button.label}
      {button.main && (
        <>
          {" "}
          <kbd>⌘⇧↵</kbd>
        </>
      )}
      {editableDraft && button === runButton && !button.main && (
        <>
          {" "}
          <kbd>⌘↵</kbd>
        </>
      )}
    </button>
  ));
  const ownMerge = offersOwnMerge && (
    <button type="button" {...(!hasMain && next)} disabled={!canFinish} onClick={finish}>
      {merging ? "Merging…" : "Merge"} {!hasMain && <kbd>⌘⇧↵</kbd>}
    </button>
  );
  const stoppable =
    task.status === "working" || task.status === "queued" || Boolean(execution.state?.runId);

  /** Where the task stands, and everything that can be done about it. */
  const step = (
    <div className={detail.step}>
      {task.conversation ? (
        <StatusBadge status={task.status} />
      ) : (
        <StatusMenu
          status={task.status}
          layout={layout}
          columnId={column.id}
          disabled={board.busy || editsDirty || merging}
          onMove={(id) => void moveToColumn(id)}
        />
      )}
      <StepNote
        task={task}
        run={lastRun}
        question={execution.answering && questionHeadline(execution.answering.request)}
        preview={board.activityPreviews.get(task.id)?.text}
      />
      <BranchChanges
        key={task.id}
        changes={changes}
        worktree={workspace?.worktree ?? false}
        worktreeBranch={
          workspace?.worktree && workspace.phase !== "merged" ? workspace.branch : null
        }
        directories={workspace?.directories ?? []}
        projectPath={worktreeDefault?.path}
        onOpenDiff={onOpenDiff}
        {...(workspace &&
          task.status !== "working" &&
          !projectDirty &&
          (!workspace.worktree || (!merging && workspace.phase !== "preparing")) && {
            onChange: setChanges,
          })}
      />
      {offersMerge && <ConflictWarning changes={changes} />}
      {gaugeByRetry && resumeGauge}
      <div className={detail.acts}>
        {stoppable && (
          <StopButton
            label={execution.answering?.pausable ? "Pause and answer later" : "Stop task"}
            disabled={board.busy || merging}
            onClick={() => {
              // A paused question stays in Needs input, ready to answer after the agent stops.
              if (execution.answering?.pausable)
                void changeStatus("needs_input", { needsInputReason: "question" });
              else void changeStatus("draft");
            }}
          >
            {execution.answering?.pausable ? "Pause" : "Stop"}
          </StopButton>
        )}
        {editableDraft ? (
          <button
            type="button"
            disabled={!canSaveAndClose}
            onClick={() => {
              void saveAndClose();
            }}
          >
            Save draft <kbd>⌘S</kbd>
          </button>
        ) : (
          editsDirty && (
            <button
              type="button"
              disabled={board.busy || !canSaveEdits}
              onClick={() => {
                void save();
              }}
            >
              Save changes
            </button>
          )
        )}
        {hasMain && ownMerge}
        {columnButtons}
        {!hasMain && ownMerge}
        {task.status === "done" && workspace?.unmerged && !mergeButton && (
          <button
            type="button"
            {...next}
            disabled={board.busy || merging || finishing}
            onClick={() => {
              void merge();
            }}
          >
            {merging ? "Merging…" : "Merge"}
          </button>
        )}
      </div>
    </div>
  );
  const failure = error && (
    <p role="alert" className={styles.error}>
      {error}
    </p>
  );

  const draftEditor = editableDraft && (
    <div
      {...images.handlers}
      className={`${detail.editor} ${images.dragging ? styles.dropTarget : ""}`}
      data-fork={task.forkedFrom ? "" : undefined}
    >
      {task.forkedFrom && (
        <p className={`${styles.help} ${detail.forkedFrom}`}>
          Forked from{" "}
          {board.tasks.some(({ id }) => id === task.forkedFrom?.taskId) ? (
            <ReferenceText text={formatTaskReference(task.forkedFrom.taskId)} />
          ) : (
            "an earlier conversation"
          )}
          . The agent starts with that conversation, so write only what to do next.
        </p>
      )}
      <PromptInput
        inputClassName={detail.prompt}
        ariaLabel="Task prompt"
        label={false}
        placeholder={
          task.forkedFrom
            ? "Write your next message. Paste or drop images to attach them."
            : "Describe the work to do. Paste or drop images to attach them."
        }
        rows={8}
        value={draft}
        disabled={board.busy}
        onChange={setDraft}
        projects={board.projects}
        defaults={board.defaults}
        rules={{ ...promptRules, commands: worktreeCommands }}
        onKeyDown={cycleMode}
      />
      <AttachmentList
        attachments={promptImages}
        uploading={images.uploading}
        onRemove={
          board.busy
            ? undefined
            : (id) => setPromptImages((current) => current.filter((image) => image.id !== id))
        }
      />
      {images.error && (
        <p role="alert" className={styles.error}>
          {images.error}
        </p>
      )}
    </div>
  );

  return (
    <aside
      ref={root}
      className={styles.detail}
      data-conversation-width={board.conversationWidth}
      aria-label="Task detail"
    >
      <header className={detail.head}>
        <div className={detail.title}>
          {editableDraft ? (
            <input
              className={styles.detailTitleInput}
              aria-label="Task title"
              placeholder="Task title (optional)"
              value={title}
              disabled={board.busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          ) : (
            <TaskTitle
              title={task.title}
              value={rename}
              onChange={setRename}
              onSave={() => {
                void saveRename();
              }}
            />
          )}
        </div>
        <div className={detail.crumbs}>
          <button type="button" onClick={onOpenProject} title="Open project">
            <span>
              {board.projects.find((item) => item.id === draft.projectId)?.name ??
                project?.name ??
                "Project"}
            </span>
          </button>
          {shownEpic && (
            <>
              <span aria-hidden="true">/</span>
              <button
                type="button"
                {...epicMenuProps(shownEpic.id)}
                onClick={(event) => {
                  if (!openInTab(event, { kind: "epic", id: shownEpic.id }))
                    onOpenEpic(shownEpic.id);
                }}
                title={`Open epic: ${shownEpic.title}`}
              >
                <span>{shownEpic.title}</span>
              </button>
            </>
          )}
        </div>
        <div className={detail.tags}>
          <TagFields
            tags={task.tags}
            disabled={board.busy}
            adding={addingTag}
            onClose={() => setAddingTag(false)}
            onChange={(tags) => {
              void changeTags(tags);
            }}
          />
        </div>
        <div className={detail.headActions}>
          {onOpenInTab && (
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Open in new tab"
              title="Open in new tab"
              onClick={onOpenInTab}
            >
              <OpenInNewIcon />
            </button>
          )}
          <CopyReferenceButton
            iconOnly
            reference={{ kind: "task", id: task.id }}
            onError={setError}
          />
          <div className={styles.detailMenu} ref={actions}>
            <button
              className={styles.iconButton}
              aria-label="Task actions"
              aria-haspopup="menu"
              aria-expanded={actionsOpen}
              onClick={() => setActionsOpen(!actionsOpen)}
            >
              <MoreIcon />
            </button>
            {actionsOpen && (
              <div className={styles.detailMenuPanel} role="menu">
                <button
                  role="menuitem"
                  disabled={board.busy}
                  onClick={() => {
                    setActionsOpen(false);
                    setEditing(true);
                  }}
                >
                  Edit task
                </button>
                <button
                  role="menuitem"
                  disabled={board.busy}
                  onClick={() => {
                    setActionsOpen(false);
                    setAddingTag(true);
                  }}
                >
                  Add tag
                </button>
                {offersFinish && !finishButton && !offersOwnMerge && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canFinish}
                    onClick={() => {
                      setActionsOpen(false);
                      finish();
                    }}
                  >
                    Mark done {!hasMain && <kbd>⌘⇧↵</kbd>}
                  </button>
                )}
                {(mergeable || leavesUnmerged) && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={board.busy || editsDirty}
                    onClick={() => {
                      setActionsOpen(false);
                      void changeStatus("done");
                    }}
                  >
                    Done without merging
                  </button>
                )}
                <button role="menuitem" onClick={onOpenProject}>
                  View project
                </button>
                {epic && (
                  <button
                    role="menuitem"
                    onClick={(event) => {
                      if (!openInTab(event, { kind: "epic", id: epic.id })) onOpenEpic(epic.id);
                    }}
                  >
                    View epic
                  </button>
                )}
                <button
                  role="menuitem"
                  disabled={board.busy}
                  onClick={() => {
                    setActionsOpen(false);
                    setConfirmArchive(true);
                  }}
                >
                  Archive task
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      {waitingFor && (waitingFor.length > 0 || Boolean(task.dependsOn?.length)) && (
        <p className={detail.readiness}>
          {waitingFor.length === 0 ? (
            "Ready: everything this task depends on is done."
          ) : (
            <>
              <span>Waiting for</span>
              {waitingFor.map((item) => (
                <span key={item.id}>
                  <TaskLink task={item} />
                  <StatusBadge status={item.status} />
                </span>
              ))}
            </>
          )}
        </p>
      )}
      {!task.forkedFrom && draftEditor}
      <TaskActivity
        key={task.id}
        taskId={task.id}
        forkedFrom={task.forkedFrom}
        onOpenFile={onOpenFile}
        runs={runs}
        prompt={editableDraft ? null : task.body}
        promptCreatedAt={task.createdAt}
        taskUpdatedAt={task.updatedAt}
        onOriginalImageCount={setOriginalImageCount}
        onContextUsage={setContextUsage}
        fold={board.collapsePreviousTurns}
        onForkPoint={setForkPoint}
        active={active}
        compacting={compactionPending}
        onCite={
          editableDraft || replyCitations.length >= MAX_CITATIONS
            ? undefined
            : (excerpt) => {
                const id = crypto.randomUUID();
                updateReply((current) => ({
                  citations: [...current.citations, { id, excerpt }],
                }));
                focusCitation(id);
              }
        }
        sideChats={sideChats}
        onAddToReply={(text) =>
          updateReply((current) => ({
            body: [current.body.trimEnd(), text].filter(Boolean).join("\n\n"),
          }))
        }
      />
      {task.forkedFrom && draftEditor}
      {!editableDraft && (
        <TaskReply
          execution={execution}
          {...(execution.answering && {
            answering: {
              agent: providerLabels[execution.state?.provider ?? provider],
              ready: execution.answering.chosenAll,
              pausable: execution.answering.pausable,
            },
          })}
          {...(modeControl && { mode: modeControl })}
          worktree={worktreeShown && workspace && <WorktreeLabel enabled={workspace.worktree} />}
          value={reply}
          onChange={(body) => updateReply((current) => ({ ...current, body }))}
          attachments={replyImages}
          onAttach={(upload) =>
            updateReply((current) => ({
              ...current,
              attachments: [...current.attachments, upload],
            }))
          }
          onRemoveAttachment={(id) =>
            updateReply((current) => ({
              ...current,
              attachments: current.attachments.filter((image) => image.id !== id),
            }))
          }
          comments={replyComments}
          onRemoveComment={(id) =>
            updateReply((current) => ({
              comments: current.comments.filter((comment) => comment.id !== id),
            }))
          }
          citations={replyCitations}
          onChangeCitations={(citations) => updateReply(() => ({ citations }))}
          onSend={() => {
            void sendReply();
          }}
          status={task.status}
          cli={isExternalRun(lastRun)}
          disabled={board.busy || merging}
          shortcuts={{
            value: draft,
            projects: board.projects,
            defaults: board.defaults,
            rules: replyRules,
            onChange: (next) =>
              setDraft((current) => ({
                ...current,
                projectId: next.projectId,
                provider: next.provider,
                model: next.model,
                effortLevel: next.effortLevel,
              })),
          }}
          step={step}
          notices={
            <>
              {workspace?.worktree && (
                <WorktreeStatus
                  workspace={workspace}
                  busy={board.busy || resolvingCheck}
                  onResolveCheck={(action) => {
                    void resolveCheck(action);
                  }}
                />
              )}
              {!agentDraft && switching && canEdit && !turnActive && (
                <SwitchContextLine
                  {...switchProps}
                  model={`${providerLabels[nextProvider]} ${modelLabel}`}
                  onChange={(context) => void changeSavedContext(context)}
                />
              )}
              {!agentDraft && !switching && canEdit && agentNotice(draft)}
              {failure}
              {replyDraft.error !== null && (
                <p role="alert" className={styles.error}>
                  Could not save or restore your unsent reply: {errorMessage(replyDraft.error)}
                </p>
              )}
            </>
          }
          contextUsage={contextUsage}
          resumeGauge={gaugeByRetry ? undefined : resumeGauge}
          {...(resumeGauge && { resumeDescription })}
          {...((canEdit || canInterrupt) && { onPickAgent: () => setAgentDraft(draft) })}
        />
      )}
      {editableDraft && (
        <footer className={detail.dock} data-status="draft">
          {step}
          <div className={detail.notices}>
            {failure}
            <TaskPermissionStatus control={execution} />
          </div>
          <div className={detail.settings}>
            <p className={styles.help} role="status">
              <AgentSummary
                label={`${providerLabels[provider]} · ${modelLabel} · ${effortLabel}`}
                disabled={board.busy}
                {...(canEdit && { onClick: () => setAgentDraft(draft) })}
              />
            </p>
            {modeControl && <PermissionModePicker {...modeControl} />}
            {workspace && worktreeDefault && worktreeShown && (
              <WorktreeButton
                enabled={workspace.worktree}
                disabled={board.busy || !worktreeToggles}
                unavailable={!worktreeDefault.git}
                onClick={() => void changeWorktree(!workspace.worktree)}
              />
            )}
          </div>
        </footer>
      )}
      {editing && (
        <Modal title="Edit task" busy={board.busy} onClose={() => setEditing(false)}>
          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label>
              Title
              <input
                autoFocus
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                disabled={board.busy}
              />
            </label>
            <div className={styles.composerProject}>
              <div className={styles.composerProjectHeader}>
                <label htmlFor={projectFieldId}>Project</label>
              </div>
              <div className={styles.composerProjectRow}>
                <select
                  id={projectFieldId}
                  value={draft.projectId}
                  onChange={(event) => setDraft({ ...draft, projectId: event.target.value })}
                  disabled={board.busy || !canEdit || Boolean(promptRules.projectLocked)}
                >
                  {!board.projects.some((item) => item.id === draft.projectId) && (
                    <option value={draft.projectId} disabled>
                      Unavailable project
                    </option>
                  )}
                  {board.projects.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                {epicsShown && (
                  <EpicPicker
                    epics={board.epics}
                    tasks={board.tasks}
                    projectId={draft.projectId}
                    value={chosenEpic}
                    disabled={board.busy}
                    buttonRef={epicButton}
                    onChange={setEpicChoice}
                  />
                )}
              </div>
              {promptRules.projectLocked && (
                <span className={styles.help}>{promptRules.projectLocked}</span>
              )}
            </div>
            {!projectDirty && (
              <PrerequisitesField
                task={task}
                tasks={board.tasks}
                value={prerequisiteChoice ?? task.dependsOn ?? noPrerequisites}
                disabled={board.busy}
                onChange={setPrerequisiteChoice}
              />
            )}
            <PromptInput
              rows={10}
              required={draft.body !== task.body}
              value={draft}
              onChange={setDraft}
              disabled={board.busy || !canEdit}
              projects={board.projects}
              defaults={board.defaults}
              rules={{
                ...promptRules,
                commands: epicsShown ? [epicCommand(() => epicButton.current?.click())] : [],
              }}
            />
            {!canEdit && (
              <p className={styles.help}>
                Only the title{epicsShown && ", epic,"} and the tasks it depends on can change until
                the current turn finishes.
              </p>
            )}
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <div className={styles.formFooter}>
              <button type="button" onClick={() => setEditing(false)}>
                Close
              </button>
              <button
                className={styles.primary}
                disabled={board.busy || !editsDirty || !canSaveEdits}
              >
                Save changes
              </button>
            </div>
          </form>
        </Modal>
      )}
      {agentDraft && (
        <TaskAgentModal
          value={agentDraft}
          onChange={(next) => setAgentDraft({ ...agentDraft, ...next })}
          board={board}
          allowDefault={isDraft && !workStarted}
          movableTo={movableTo}
          modelLocked={hasStarted === undefined}
          notice={agentNotice(agentDraft)}
          stops={turnActive}
          newAgent={hasStarted && nextProvider !== lastRun?.provider ? nextProvider : null}
          valid={
            workStarted
              ? contextDirty || JSON.stringify(agentDraft) !== JSON.stringify(promptDraftFor(task))
              : savable(agentDraft)
          }
          error={error}
          onSave={() => {
            if (workStarted) {
              void saveAgent(agentDraft);
              return;
            }
            setDraft(agentDraft);
            void save(undefined, agentDraft);
          }}
          onClose={() => setAgentDraft(null)}
        />
      )}
      {delegating !== null && (
        <DelegateDialog
          directions={delegating}
          epicTitle={epic?.title}
          allowsEpics={task.projectId !== GENERAL_PROJECT_ID}
          onSend={delegate}
          onClose={() => setDelegating(null)}
        />
      )}
      {confirmArchive && (
        <Modal
          title="Archive task?"
          busy={board.busy}
          onClose={() => setConfirmArchive(false)}
          initialFocusRef={archiveButton}
        >
          <div className={styles.form}>
            <p>This task will be removed from the board. Its history and files will be kept.</p>
            {task.status === "working" && (
              <p className={styles.help}>Its running attempt will be stopped.</p>
            )}
            <div className={styles.formFooter}>
              <button disabled={board.busy} onClick={() => setConfirmArchive(false)}>
                Keep task
              </button>
              <button
                ref={archiveButton}
                className={styles.primary}
                disabled={board.busy}
                onKeyDown={(event) => {
                  // Holding the key that opened this must not also confirm it.
                  if (event.key === "Enter" && event.repeat) event.preventDefault();
                }}
                onClick={() => {
                  void archive();
                }}
              >
                Archive task
              </button>
            </div>
          </div>
        </Modal>
      )}
    </aside>
  );
}

/** The latest about a task, beside its status. */
function StepNote({
  task,
  run,
  question,
  preview,
}: {
  task: Task;
  run: Run | undefined;
  question: string | null | undefined;
  preview: string | undefined;
}) {
  if (question)
    return (
      <span className={detail.note} data-question="">
        {question}
      </span>
    );
  const { startedAt = null, finishedAt = null } = run?.timing ?? {};
  if (task.status === "working")
    return (
      <span className={detail.note} title={preview}>
        {startedAt !== null && finishedAt === null && <Elapsed since={startedAt} />}
        {preview && ` ${preview}`}
      </span>
    );
  if (task.needsInputReason)
    return <span className={detail.note}>{needsInputLabels[task.needsInputReason]}</span>;
  const finished = task.status === "pending_approval" || task.status === "done";
  return (
    <span
      className={detail.note}
      title={finished && finishedAt !== null ? fullTime(finishedAt) : undefined}
    >
      {finished && finishedAt !== null && `Finished ${shortTime(finishedAt)}`}
    </span>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return <time>{formatDuration(now - since)}</time>;
}

/** Mounted only while open, so opening it refreshes the agent's models. */
function TaskAgentModal({
  value,
  onChange,
  board,
  allowDefault,
  movableTo,
  modelLocked,
  notice,
  stops,
  newAgent,
  valid,
  error,
  onSave,
  onClose,
}: {
  value: AgentDraft;
  onChange: (next: AgentDraft) => void;
  board: BoardState;
  allowDefault: boolean;
  movableTo: readonly AgentProvider[] | undefined;
  modelLocked: boolean;
  notice: ReactNode;
  /** Saving stops the turn that is running, then continues with these choices. */
  stops: boolean;
  /** The agent a started task would move to. */
  newAgent: AgentProvider | null;
  valid: boolean;
  error: string | null;
  onSave: () => void;
  onClose: () => void;
}) {
  const discovery = useAgentCatalog(
    agentProviderSchema.parse(value.provider || board.defaults.provider),
  );
  return (
    <Modal title="Task agent" busy={board.busy} onClose={onClose}>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <fieldset className={styles.fields} disabled={board.busy}>
          <AgentFields
            value={value}
            onChange={onChange}
            defaults={board.defaults}
            discovery={discovery}
            allowDefault={allowDefault}
            movableTo={movableTo}
            modelLocked={modelLocked}
          />
        </fieldset>
        {notice}
        {newAgent && (
          <p className={styles.help}>
            {providerLabels[newAgent]} starts in its own permission mode. Full Access doesn’t carry
            over.
          </p>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.formFooter}>
          <RefreshModelsButton discovery={discovery} disabled={board.busy} />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className={styles.primary} disabled={board.busy || !valid}>
            {stops ? "Stop and switch" : "Save changes"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const agentInput = ({ provider, model, effortLevel }: AgentDraft) => ({
  provider: provider ? agentProviderSchema.parse(provider) : null,
  model: model.trim() || null,
  effortLevel: effortLevel.trim() || null,
});
