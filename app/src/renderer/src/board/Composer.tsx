import { agentProviderSchema, GENERAL_PROJECT_ID, type Epic, type Project } from "#schema";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import styles from "../App.module.css";
import { api } from "../api";
import { AgentPicker } from "./AgentPicker";
import { EpicPicker } from "./EpicPicker";
import type { BoardState } from "./use-board";
import {
  chooseAgent,
  composerAgent,
  createComposerDraftStorage,
  createDraftAutosave,
  previewDefaults,
  restoreComposerDraft,
  type ComposerDraft,
} from "./composer-draft";
import { PromptInput } from "./PromptInput";
import { Modal } from "./Modal";
import { AttachmentList, useImageAttachments } from "./Attachments";
import { hasCommand } from "./shortcuts";
import { configuredPermissionMode, hiddenModes, visibleModes } from "./agent-visibility";
import { epicCommand, toggleWorktreeCommand } from "./prompt-shortcuts";
import { errorMessage, titleFromPrompt } from "./task-display";
import { AddTagButton, TagFields } from "./TaskTags";
import { saveTaskWorktree, useProjectBranch, useWorktreeDefault } from "./use-workspaces";
import { WorktreeButton } from "./Worktree";
import { BranchIcon } from "./icons";
import { PermissionModePicker, reserveModeShortcut } from "./TaskPermissions";
import {
  openCodeMode,
  defaultPermissionMode,
  lastPermissionMode,
  permissionModes,
  nextPermissionMode,
} from "../../../shared/permission-modes";

const recovery = createComposerDraftStorage(api);

export function Composer({
  projects,
  projectId,
  epic: startingEpic,
  board,
  onClose,
}: {
  projects: Project[];
  projectId: string;
  /** The epic to start in, unless there is an unsent prompt. */
  epic?: Epic | undefined;
  board: BoardState;
  onClose: () => void;
}) {
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const epicButton = useRef<HTMLButtonElement>(null);
  const [stored, setDraft] = useState<ComposerDraft>(() =>
    restoreComposerDraft(null, null, projects, projectId, board.defaults),
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [addingTag, setAddingTag] = useState(false);
  const projectFieldId = useId();
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autosave] = useState(() =>
    createDraftAutosave(recovery, (reason) => {
      setSaving(false);
      setRecoveryError(
        reason ? `Could not save your unsent prompt: ${errorMessage(reason)}` : null,
      );
    }),
  );
  // Unchosen agent fields follow the navbar's defaults, even while the dialog is open.
  const draft = previewDefaults(stored, board.defaults);
  const latest = useRef(stored);
  const busy = board.busy || loading || submitting;
  const attachments = draft.attachments ?? [];
  const images = useImageAttachments(
    attachments.length,
    (upload) =>
      changeDraft({
        ...latest.current,
        attachments: [...(latest.current.attachments ?? []), upload],
      }),
    busy,
  );
  const canSubmit =
    !busy && !images.uploading && titleFromPrompt(draft.body) !== "" && draft.projectId !== "";
  const permissionProvider = agentProviderSchema.parse(draft.provider || board.defaults.provider);
  const hidden = hiddenModes(board.visibility, permissionProvider);
  const fallbackMode = defaultPermissionMode(permissionProvider, hidden);
  const configuredMode = configuredPermissionMode(board.visibility, permissionProvider);
  const lastMode = lastPermissionMode(board.lastModes, permissionProvider);
  const rememberedMode = lastMode && !hidden.includes(lastMode) ? lastMode : fallbackMode;
  const startingMode = configuredMode ?? rememberedMode;
  const chosenMode =
    draft.permissionProvider === permissionProvider ? draft.permissionMode : undefined;
  const permissionMode = chosenMode || startingMode;
  // Main resolves defaults for the task's assigned provider.
  const savedMode =
    chosenMode || (!configuredMode && rememberedMode !== fallbackMode ? rememberedMode : null);
  const modes = visibleModes(
    board.visibility,
    permissionProvider,
    permissionModes(permissionProvider),
    [permissionMode],
  );
  const epicsShown = draft.projectId !== "" && draft.projectId !== GENERAL_PROJECT_ID;
  const epic = epicsShown && draft.epic?.projectId === draft.projectId ? draft.epic : undefined;
  /** The epic's tasks use worktrees from its branch, whatever the project's default. */
  const epicBranch = epic?.id && board.epics.find(({ id }) => id === epic.id)?.branch;
  const worktreeDefault = useWorktreeDefault(draft.projectId);
  const worktreeChoice =
    draft.worktree?.projectId === draft.projectId ? draft.worktree.enabled : undefined;
  const worktreeEnabled =
    worktreeChoice ?? (Boolean(epicBranch) || (worktreeDefault?.enabled ?? false));
  const worktreeCommand = toggleWorktreeCommand(worktreeEnabled);
  // Outside Git, a project that defaults to worktrees can still turn them off for one task.
  const worktreeShown =
    worktreeDefault !== null && (worktreeDefault.git || worktreeDefault.enabled || worktreeEnabled);
  const worktreeToggles = worktreeShown && (worktreeDefault.git || worktreeEnabled);
  const projectBranch = useProjectBranch(draft.projectId);
  const defaultBranch = projects.find(({ id }) => id === draft.projectId)?.defaultBranch;
  const branch = (worktreeEnabled && (epicBranch || defaultBranch)) || projectBranch;
  function chooseMode(mode: string) {
    // A mode belongs to the agent shown, but choosing one leaves the agent unassigned.
    changeDraft({
      ...draft,
      permissionProvider,
      permissionMode: mode,
    });
  }
  function cycleMode(event: KeyboardEvent) {
    if (!reserveModeShortcut(event) || busy) return;
    const next = nextPermissionMode(modes, permissionMode);
    if (next) chooseMode(next);
  }

  useEffect(() => {
    let mounted = true;
    void Promise.all([recovery.load(), recovery.loadLastProject()]).then(
      ([saved, lastProjectId]) => {
        if (!mounted) return;
        latest.current = restoreComposerDraft(
          saved,
          lastProjectId,
          projects,
          projectId,
          board.defaults,
          startingEpic && {
            projectId: startingEpic.projectId,
            id: startingEpic.id,
            title: startingEpic.title,
          },
        );
        setDraft(latest.current);
        setLoading(false);
      },
      (reason) => {
        if (mounted)
          setRecoveryError(
            `Could not restore your unsent prompt: ${errorMessage(reason)}. Close and reopen New task to try again.`,
          );
      },
    );
    return () => {
      mounted = false;
    };
    // Load only on opening; board polling must not replace edits.
  }, []);

  useEffect(() => {
    if (!loading) promptRef.current?.focus();
  }, [loading]);

  useEffect(() => {
    const flush = () => void autosave.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [autosave]);

  function changeDraft(next: ComposerDraft) {
    latest.current = next;
    setDraft(next);
    setSaving(true);
    autosave.schedule(next);
  }

  async function submit(queue: boolean) {
    if (!canSubmit) return;
    if (queue && permissionProvider === "opencode" && chosenMode !== openCodeMode) {
      setError("OpenCode runs without a sandbox. Choose its permission mode to start this task.");
      return;
    }
    setSubmitting(true);
    setError(null);
    const agent = composerAgent(draft);
    // ⌘S and ⌘↵ in the tag field add the typed tag in the same event.
    const tags = latest.current.tags ?? [];
    let created;
    try {
      let epicId = epic?.id;
      if (epic && !epicId) {
        const { projectId, title } = epic;
        epicId = (await board.createEpic({ projectId, title, body: "" })).id;
        // Epics can't be deleted, so trying again must reuse this one.
        changeDraft({ ...latest.current, epic: { projectId, id: epicId, title } });
      }
      created = await board.createTask({
        projectId: draft.projectId,
        title: titleFromPrompt(draft.body),
        body: draft.body,
        provider: agent.provider ? agentProviderSchema.parse(agent.provider) : null,
        model: agent.model.trim() || null,
        effortLevel: agent.effortLevel.trim() || null,
        ...(tags.length > 0 ? { tags } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      if (epicId) {
        try {
          await board.setTaskEpic({ taskId: created.id, epicId });
        } catch (reason) {
          board.setError(
            `Task saved as a draft; it could not be added to its epic: ${errorMessage(reason)}`,
          );
          queue = false;
        }
      }
      if (savedMode) {
        try {
          await api.call("tasks.setPermissionMode", { id: created.id, mode: savedMode });
        } catch (reason) {
          board.setError(
            `Task saved as a draft; its permission mode could not be saved: ${errorMessage(reason)}`,
          );
          queue = false;
        }
      }
      if (worktreeDefault !== null && worktreeChoice !== undefined) {
        try {
          await saveTaskWorktree(created.projectId, created.id, worktreeChoice);
        } catch (reason) {
          board.setError(
            `Task saved as a draft; its worktree choice could not be saved: ${errorMessage(reason)}`,
          );
          queue = false;
        }
      }
    } catch (reason) {
      setError(errorMessage(reason));
      setSubmitting(false);
      return;
    }
    await Promise.all([
      recovery
        .saveLastProject(created.projectId)
        .catch((reason) =>
          board.setError(
            `Task created, but its project could not be remembered: ${errorMessage(reason)}`,
          ),
        ),
      autosave
        .clear()
        .catch((reason) =>
          board.setError(
            `Task created, but its saved composer prompt could not be cleared: ${errorMessage(reason)}`,
          ),
        ),
    ]);
    onClose();
    if (queue) {
      // The draft already exists, so a failed queue is reported on the board instead of here.
      await board
        .updateTask({ id: created.id, status: "queued" })
        .catch((reason) =>
          board.setError(`Saved as a draft but not queued: ${errorMessage(reason)}`),
        );
    }
  }
  return (
    <Modal
      title="New task"
      busy={board.busy || submitting}
      onClose={onClose}
      initialFocusRef={promptRef}
      actions={<AddTagButton disabled={busy || addingTag} onClick={() => setAddingTag(true)} />}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(true);
        }}
        onKeyDown={(event) => {
          if (!hasCommand(event.nativeEvent)) return;
          const key = event.key.toLowerCase();
          if (key !== "s" && key !== "enter") return;
          event.preventDefault();
          void submit(key === "enter");
        }}
        {...images.handlers}
        className={`${styles.form} ${images.dragging ? styles.dropTarget : ""}`}
      >
        <div className={styles.composerProject}>
          <div className={styles.composerProjectHeader}>
            <label htmlFor={projectFieldId}>Project</label>
            <TagFields
              tags={draft.tags ?? []}
              disabled={busy}
              adding={addingTag}
              onClose={() => setAddingTag(false)}
              onChange={(tags) => changeDraft({ ...latest.current, tags })}
            />
          </div>
          <div className={styles.composerProjectRow}>
            <select
              id={projectFieldId}
              value={draft.projectId}
              onChange={(event) => changeDraft({ ...draft, projectId: event.target.value })}
              disabled={busy}
              required
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
            {epicsShown && (
              <EpicPicker
                epics={board.epics}
                tasks={board.tasks}
                projectId={draft.projectId}
                value={epic}
                disabled={busy}
                buttonRef={epicButton}
                onChange={(next) => {
                  const changed = { ...latest.current };
                  if (next) changed.epic = next;
                  else delete changed.epic;
                  changeDraft(changed);
                }}
              />
            )}
            <AgentPicker
              label="Agent for this task"
              value={{
                provider: permissionProvider,
                model: draft.model,
                effortLevel: draft.effortLevel,
              }}
              onChange={(next) =>
                changeDraft(chooseAgent(draft, { ...draft, ...next }, board.defaults))
              }
              disabled={busy}
            />
          </div>
        </div>
        <fieldset className={styles.fields} disabled={busy}>
          <PromptInput
            value={draft}
            onChange={(next) => changeDraft(chooseAgent(draft, next, board.defaults))}
            projects={projects}
            defaults={board.defaults}
            rules={{
              inheritDefaults: false,
              commands: [
                ...(epicsShown ? [epicCommand(() => epicButton.current?.click())] : []),
                ...(worktreeToggles ? [worktreeCommand] : []),
              ],
            }}
            promptRef={promptRef}
            autoFocus
            onKeyDown={cycleMode}
            placeholder="Describe the work. Use @ for a project or # for agent, model, and effort. Paste or drop images to attach them."
          />
        </fieldset>
        <AttachmentList
          attachments={attachments}
          uploading={images.uploading}
          onRemove={
            busy
              ? undefined
              : (id) =>
                  changeDraft({
                    ...draft,
                    attachments: attachments.filter((attachment) => attachment.id !== id),
                  })
          }
        />
        {images.error && (
          <p role="alert" className={styles.error}>
            {images.error}
          </p>
        )}
        {recoveryError && (
          <p role="alert" className={styles.error}>
            {recoveryError}
          </p>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <footer className={`${styles.formFooter} ${styles.composerFooter}`}>
          <div className={styles.composerOptions}>
            <PermissionModePicker
              modes={modes}
              value={permissionMode}
              disabled={busy}
              onChange={chooseMode}
              onKeyDown={cycleMode}
            />
            {worktreeShown && (
              <WorktreeButton
                enabled={worktreeEnabled}
                disabled={busy || !worktreeToggles}
                unavailable={!worktreeDefault.git}
                onClick={() => changeDraft(worktreeCommand.apply(latest.current))}
              />
            )}
            {worktreeDefault?.git && branch && (
              <span
                className={styles.composerBranch}
                title={
                  worktreeEnabled
                    ? `The worktree branches from ${branch}${branch === epicBranch ? ", the epic's branch," : ""} and merges back into it.`
                    : `This task works on ${branch} in the project folder.`
                }
              >
                <BranchIcon className={styles.branchIcon} />
                <code>{branch}</code>
              </span>
            )}
          </div>
          <div className={styles.composerActions}>
            <span
              className={styles.composerSaveStatus}
              role="status"
              aria-label={
                loading
                  ? "Restoring your unsent prompt"
                  : saving
                    ? "Saving your unsent prompt"
                    : undefined
              }
              title={
                loading
                  ? "Restoring your unsent prompt…"
                  : saving
                    ? "Saving your unsent prompt…"
                    : undefined
              }
            >
              {(loading || saving) && <span className={styles.pillSpinner} aria-hidden="true" />}
            </span>
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => {
                void submit(false);
              }}
            >
              Save draft <kbd>⌘S</kbd>
            </button>
            <button className={styles.primary} disabled={!canSubmit}>
              {submitting ? "Saving…" : "Queue"} <kbd>⌘↵</kbd>
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
