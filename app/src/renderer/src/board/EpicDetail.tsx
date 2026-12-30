import type { Epic } from "#schema";
import { useEffect, useMemo, useState } from "react";

import styles from "../App.module.css";
import { useOpenInTab } from "./open-reference";
import { CopyReferenceButton } from "./CopyReferenceButton";
import { emptyEpicFields, EpicFields } from "./EpicFields";
import { EpicTaskPicker } from "./EpicTaskPicker";
import { EpicBranch } from "./EpicBranch";
import { CloseIcon } from "./icons";
import { Markdown } from "./Markdown";
import { StatusCounts } from "./StatusCounts";
import { TaskCard } from "./TaskCard";
import { compareBoardTasks, epicProgress, errorMessage } from "./task-display";
import { toggleTaskCheckbox } from "./task-list";
import { TaskTitle } from "./TaskTitle";
import type { BoardState } from "./use-board";
import { useEpicBranchPattern } from "./use-workspaces";
import { epicBranchName } from "../../../shared/worktrees";

/** An epic's page: its notes, progress, and every task in it, finished ones included. */
export function EpicDetail({
  epic,
  board,
  terminalTaskIds,
  onClose,
  onOpenProject,
  onSelectTask,
  onDirtyChange,
}: {
  epic: Epic;
  board: BoardState;
  terminalTaskIds?: ReadonlySet<string> | undefined;
  onClose: () => void;
  onOpenProject: () => void;
  onSelectTask: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  // Each is null while it isn't being edited.
  const [title, setTitle] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const pattern = useEpicBranchPattern(epic.projectId);
  /** What the branch field starts with, so leaving it alone isn't an unsaved change. */
  const suggestedBranch = epicBranchName(pattern, epic.title);
  const [draft, setDraft] = useState(emptyEpicFields);
  const [error, setError] = useState("");
  const openInTab = useOpenInTab();
  const members = useMemo(
    () => board.tasks.filter((task) => task.epicId === epic.id).sort(compareBoardTasks),
    [board.tasks, epic.id],
  );
  const unassigned = useMemo(
    () => board.tasks.filter((task) => task.projectId === epic.projectId && !task.epicId),
    [board.tasks, epic.projectId],
  );

  const dirty =
    (title !== null && title.trim() !== "" && title.trim() !== epic.title) ||
    (notes !== null && notes !== epic.body) ||
    (branch !== null && branch.trim() !== (epic.branch ?? suggestedBranch)) ||
    Boolean(draft.title || draft.body);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  async function run(work: () => Promise<unknown>) {
    setError("");
    try {
      await work();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  function saveTitle() {
    const next = title?.trim();
    if (!next || next === epic.title) {
      setTitle(null);
      return;
    }
    void run(async () => {
      await board.updateEpic({ id: epic.id, title: next, body: epic.body });
      setTitle(null);
    });
  }

  function toggleTask(index: number) {
    const body = toggleTaskCheckbox(epic.body, index);
    if (body === null) return;
    void run(() => board.updateEpic({ id: epic.id, title: epic.title, body }));
  }

  return (
    <section className={styles.detail} aria-label="Epic detail">
      <div className={styles.detailScroll}>
        <div className={styles.projectPage}>
          <header className={styles.detailHeader}>
            <button className={styles.detailProject} onClick={onOpenProject} title="Open project">
              <span>
                {board.projects.find((project) => project.id === epic.projectId)?.name ?? "Project"}
              </span>
              <span aria-hidden="true">→</span>
            </button>
            <div className={styles.detailHeaderActions}>
              <CopyReferenceButton reference={{ kind: "epic", id: epic.id }} onError={setError} />
              <button
                className={styles.iconButton}
                aria-label="Close epic detail"
                title="Close (Esc or ⌘W)"
                onClick={onClose}
              >
                <CloseIcon />
              </button>
            </div>
          </header>
          <div className={styles.detailTitleRow}>
            <TaskTitle
              title={epic.title}
              value={title}
              label="Epic title"
              maxLength={200}
              onChange={setTitle}
              onSave={saveTitle}
            />
            <span className={styles.count}>{epicProgress(members)}</span>
          </div>
          {error && <p role="alert">{error}</p>}

          <section className={styles.projectCard} aria-label="Notes">
            <div className={styles.projectSectionHeading}>
              <h3>Plan and goal</h3>
              {notes === null && (
                <button type="button" onClick={() => setNotes(epic.body)}>
                  Edit notes
                </button>
              )}
            </div>
            {notes === null ? (
              epic.body ? (
                <div className={styles.markdown}>
                  <Markdown text={epic.body} onToggleTask={toggleTask} />
                </div>
              ) : (
                <p className={styles.help}>No notes yet</p>
              )
            ) : (
              <form
                className={styles.epicForm}
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(async () => {
                    await board.updateEpic({ id: epic.id, title: epic.title, body: notes });
                    setNotes(null);
                  });
                }}
              >
                <textarea
                  aria-label="Plan and goal"
                  maxLength={12000}
                  rows={8}
                  autoFocus
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
                <div className={styles.epicRow}>
                  <button disabled={board.busy}>Save</button>
                  <button type="button" onClick={() => setNotes(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </section>

          <EpicBranch
            saved={epic.branch}
            value={branch}
            suggested={suggestedBranch}
            busy={board.busy}
            onChange={setBranch}
            onSave={(next) =>
              board.setEpicBranch(epic.id, next).then(() => {
                setBranch(null);
              })
            }
          />

          <section className={styles.projectRecent} aria-label="Tasks">
            <div className={styles.projectSectionHeading}>
              <h3>Tasks</h3>
              <StatusCounts tasks={members} />
            </div>
            {members.length > 0 && (
              <ul className={styles.epicTasks}>
                {members.map((task) => (
                  <li key={task.id}>
                    <TaskCard
                      task={task}
                      selected={false}
                      showStatus
                      running={board.runningTaskIds.has(task.id)}
                      cli={board.cliTaskIds.has(task.id)}
                      activityPreview={board.activityPreviews.get(task.id)}
                      workspace={board.cardWorkspaces.get(task.id)}
                      showTerminalIndicator={terminalTaskIds?.has(task.id) ?? false}
                      onClick={(event) => {
                        if (!openInTab(event, { kind: "task", id: task.id })) onSelectTask(task.id);
                      }}
                    />
                    <button
                      type="button"
                      className={styles.iconButton}
                      aria-label={`Remove ${task.title} from epic`}
                      title="Remove from epic"
                      disabled={board.busy}
                      onClick={() =>
                        void run(() => board.setTaskEpic({ taskId: task.id, epicId: null }))
                      }
                    >
                      <CloseIcon />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={styles.projectCard} aria-label="Add tasks">
            <h3>Add tasks</h3>
            <EpicTaskPicker
              tasks={unassigned}
              disabled={board.busy}
              onSelect={(taskId) => void run(() => board.setTaskEpic({ taskId, epicId: epic.id }))}
            />
            <form
              className={styles.epicForm}
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  await board.addEpicTask({ id: epic.id, ...draft });
                  setDraft(emptyEpicFields);
                });
              }}
            >
              <EpicFields
                titleLabel="New task title"
                bodyLabel="Task prompt"
                value={draft}
                onChange={setDraft}
              />
              <button disabled={board.busy}>Save draft</button>
            </form>
          </section>
        </div>
      </div>
    </section>
  );
}
