import type { Project, Task, TaskStatus } from "#schema";
import { useState } from "react";

import styles from "../App.module.css";
import type { TaskActivityPreview } from "./activity-preview";
import { StatusBadge } from "./StatusBadge";
import { TaskCard } from "./TaskCard";
import { compareBoardTasks, statusLabels } from "./task-display";
import type { CardWorkspace } from "./use-workspaces";

/** Queued stacks below Working when tasks are waiting to run. */
const columns: readonly (TaskStatus | readonly TaskStatus[])[] = [
  "draft",
  ["working", "queued"],
  "needs_input",
  "pending_approval",
  "done",
];
const taskDragType = "application/x-bottleneck-task";

export function Board({
  tasks,
  projects,
  epicTitles,
  runningTaskIds,
  cliTaskIds,
  activityPreviews,
  cardWorkspaces,
  terminalTaskIds,
  showWarmCacheIndicators = false,
  selectedId,
  busy,
  onSelect,
  onMove,
  onCreate,
}: {
  tasks: Task[];
  projects: Project[];
  /** Epic titles by epic id. Epics themselves are not on the board. */
  epicTitles?: ReadonlyMap<string, string>;
  runningTaskIds: ReadonlySet<string>;
  cliTaskIds: ReadonlySet<string>;
  activityPreviews: ReadonlyMap<string, TaskActivityPreview>;
  terminalTaskIds?: ReadonlySet<string> | undefined;
  cardWorkspaces?: ReadonlyMap<string, CardWorkspace>;
  showWarmCacheIndicators?: boolean;
  selectedId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onMove: (tasks: Task[], status: TaskStatus) => Promise<void>;
  onCreate: () => void;
}) {
  const [dropTarget, setDropTarget] = useState<TaskStatus | null>(null);
  const [selectedCards, setSelectedCards] = useState<ReadonlySet<string>>(() => new Set());
  const [dragSource, setDragSource] = useState<{
    id: string;
    status: TaskStatus;
    ids: ReadonlySet<string>;
  } | null>(null);

  const selectedTasks = tasks.filter(({ id }) => selectedCards.has(id));
  if (selectedTasks.length !== selectedCards.size)
    setSelectedCards(new Set(selectedTasks.map(({ id }) => id)));

  function clearDrag() {
    setDropTarget(null);
    setDragSource(null);
  }

  // A refresh can remove the source button before it receives dragend.
  if (
    dragSource &&
    !tasks.some(({ id, status }) => id === dragSource.id && status === dragSource.status)
  )
    clearDrag();

  function column(status: TaskStatus) {
    const items = tasks.filter((task) => task.status === status).sort(compareBoardTasks);
    if (status === "queued" && items.length === 0) return null;

    return (
      <section
        key={status}
        className={`${styles.column} ${dropTarget === status ? styles.dropTarget : ""}`}
        aria-label={statusLabels[status]}
        data-status={status}
        onDragOver={(event) => {
          if (!busy && dragSource && event.dataTransfer.types.includes(taskDragType)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropTarget(status);
          }
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setDropTarget(null);
        }}
        onDrop={(event) => {
          if (!dragSource || event.dataTransfer.getData(taskDragType) !== dragSource.id) return;
          event.preventDefault();
          clearDrag();
          if (busy) return;
          const moving = tasks.filter(
            (task) => dragSource.ids.has(task.id) && task.status !== status,
          );
          if (moving.length === 0) return;
          setSelectedCards(new Set());
          void onMove(moving, status);
        }}
      >
        <header className={styles.columnHeader}>
          <StatusBadge status={status} />
          <span className={styles.count}>{items.length}</span>
          {status === "draft" && (
            <button
              className={styles.columnAdd}
              aria-label="Create draft task"
              title="New task (N)"
              onClick={onCreate}
              disabled={busy || projects.length === 0}
            >
              +
            </button>
          )}
        </header>
        <div className={styles.cards}>
          {items.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              projectName={
                projects.find((project) => project.id === task.projectId)?.name ?? "Project"
              }
              epicTitle={task.epicId && epicTitles?.get(task.epicId)}
              selected={selectedId === task.id || selectedCards.has(task.id)}
              running={runningTaskIds.has(task.id)}
              cli={cliTaskIds.has(task.id)}
              activityPreview={activityPreviews.get(task.id)}
              workspace={cardWorkspaces?.get(task.id)}
              showTerminalIndicator={terminalTaskIds?.has(task.id) ?? false}
              showWarmCacheIndicator={showWarmCacheIndicators}
              className={dragSource?.ids.has(task.id) ? styles.draggingCard : ""}
              draggable={!busy}
              onDragStart={(event) => {
                event.dataTransfer.setData(taskDragType, task.id);
                event.dataTransfer.effectAllowed = "move";
                const ids = selectedCards.has(task.id) ? selectedCards : new Set([task.id]);
                setDragSource({ id: task.id, status, ids });
              }}
              onDragEnd={clearDrag}
              onClick={(event) => {
                if (event.shiftKey) {
                  setSelectedCards((current) => {
                    const next = new Set(current);
                    if (next.has(task.id)) next.delete(task.id);
                    else next.add(task.id);
                    return next;
                  });
                } else {
                  setSelectedCards(new Set());
                  onSelect(task.id);
                }
              }}
            />
          ))}
          {items.length === 0 && (
            <p className={styles.emptyColumn}>
              {status === "draft" ? "Ideas start here" : "No tasks"}
            </p>
          )}
        </div>
      </section>
    );
  }

  return (
    <div
      className={styles.board}
      aria-label="Task board"
      onClick={(event) => {
        if (
          selectedCards.size &&
          event.target instanceof Element &&
          !event.target.closest("button")
        )
          setSelectedCards(new Set());
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && selectedCards.size) {
          event.preventDefault();
          setSelectedCards(new Set());
        }
      }}
    >
      {columns.map((entry) =>
        typeof entry === "string" ? (
          column(entry)
        ) : (
          <div key={entry.join("-")} className={styles.columnStack}>
            {entry.map(column)}
          </div>
        ),
      )}
    </div>
  );
}
