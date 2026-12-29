import type { BoardColumn, BoardLayout, Project, Task, TaskStatus } from "#schema";
import { useState } from "react";

import styles from "../App.module.css";
import { columnStacks, columnVisibility, resolveColumn } from "../../../shared/board-layout";
import type { TaskActivityPreview } from "./activity-preview";
import { BoltIcon, CloseIcon, MoreIcon } from "./icons";
import { StatusBadge } from "./StatusBadge";
import { TaskCard } from "./TaskCard";
import { compareBoardTasks } from "./task-display";
import type { CardWorkspace } from "./use-workspaces";

const taskDragType = "application/x-bottleneck-task";
/** What an agent is doing is worth showing wherever its card is. */
const agentStatuses: ReadonlySet<TaskStatus> = new Set(["queued", "working", "needs_input"]);

export function Board({
  layout,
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
  onEditColumn,
}: {
  layout: BoardLayout;
  tasks: Task[];
  projects: Project[];
  /** Epic titles by epic id. */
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
  onMove: (tasks: Task[], columnId: string) => Promise<void>;
  onCreate: () => void;
  onEditColumn: (columnId: string) => void;
}) {
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [selectedCards, setSelectedCards] = useState<ReadonlySet<string>>(() => new Set());
  /** Hidden columns the user opened to see their cards. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [dragSource, setDragSource] = useState<{
    id: string;
    columnId: string;
    ids: ReadonlySet<string>;
  } | null>(null);

  const selectedTasks = tasks.filter(({ id }) => selectedCards.has(id));
  if (selectedTasks.length !== selectedCards.size)
    setSelectedCards(new Set(selectedTasks.map(({ id }) => id)));

  const columnIds = new Map(tasks.map((task) => [task.id, resolveColumn(layout, task).id]));

  function clearDrag() {
    setDropTarget(null);
    setDragSource(null);
  }

  // A refresh can remove the source button before it receives dragend.
  if (dragSource && columnIds.get(dragSource.id) !== dragSource.columnId) clearDrag();

  function setOpen(id: string, open: boolean) {
    setOpened((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function column(item: BoardColumn) {
    const items = tasks.filter(({ id }) => columnIds.get(id) === item.id);
    const visibility = columnVisibility(item.show, items.length);
    if (visibility === "absent") return null;
    const collapsed = visibility === "collapsed" && !opened.has(item.id);
    const isStart = item.id === layout.landing.draft;
    const dropHandlers = {
      onDragOver: (event: React.DragEvent) => {
        if (!busy && dragSource && event.dataTransfer.types.includes(taskDragType)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropTarget(item.id);
        }
      },
      onDragLeave: (event: React.DragEvent) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setDropTarget(null);
      },
      onDrop: (event: React.DragEvent) => {
        if (!dragSource || event.dataTransfer.getData(taskDragType) !== dragSource.id) return;
        event.preventDefault();
        clearDrag();
        if (busy) return;
        const moving = tasks.filter(
          (task) => dragSource.ids.has(task.id) && columnIds.get(task.id) !== item.id,
        );
        if (moving.length === 0) return;
        setSelectedCards(new Set());
        void onMove(moving, item.id);
      },
    };

    if (collapsed) {
      const cards = `${items.length} ${items.length === 1 ? "card" : "cards"}`;
      return (
        <section
          key={item.id}
          className={`${styles.column} ${styles.columnRail} ${dropTarget === item.id ? styles.dropTarget : ""}`}
          aria-label={item.name}
          data-status={item.tone}
          {...dropHandlers}
        >
          <button
            type="button"
            aria-label={`Show ${item.name}, ${cards}`}
            title={`${item.name} is hidden. Click to show its ${cards}.`}
            onClick={() => setOpen(item.id, true)}
          >
            <span className={styles.count}>{items.length}</span>
            <StatusBadge status={item.tone} label={item.name} />
          </button>
        </section>
      );
    }

    return (
      <section
        key={item.id}
        className={`${styles.column} ${dropTarget === item.id ? styles.dropTarget : ""}`}
        aria-label={item.name}
        data-status={item.tone}
        {...dropHandlers}
      >
        <header className={styles.columnHeader}>
          <StatusBadge status={item.tone} label={item.name} />
          <span className={styles.count}>{items.length}</span>
          {item.arrival.action === "run" && item.arrival.instructions.trim() && (
            <span
              className={styles.columnAgent}
              role="img"
              aria-label="Runs an agent when a card arrives"
              title="Runs an agent when a card arrives"
            >
              <BoltIcon />
            </span>
          )}
          <span className={styles.columnActions}>
            <button
              type="button"
              className={`${styles.columnAdd} ${styles.columnEdit}`}
              aria-label={`Edit ${item.name} column`}
              title="Edit columns"
              onClick={() => onEditColumn(item.id)}
              disabled={busy}
            >
              <MoreIcon />
            </button>
            {item.show === "hidden" && (
              <button
                type="button"
                className={styles.columnAdd}
                aria-label={`Hide ${item.name}`}
                title="Hide column"
                onClick={() => setOpen(item.id, false)}
              >
                <CloseIcon />
              </button>
            )}
            {isStart && (
              <button
                type="button"
                className={styles.columnAdd}
                aria-label="Create draft task"
                title="New task (N)"
                onClick={onCreate}
                disabled={busy || projects.length === 0}
              >
                +
              </button>
            )}
          </span>
        </header>
        <div className={styles.cards}>
          {items.sort(compareBoardTasks).map((task) => {
            const workspace = cardWorkspaces?.get(task.id);
            const inLanding = layout.landing[task.status] === item.id;
            return (
              <div
                key={task.id}
                className={`${styles.cardItem} ${dragSource?.ids.has(task.id) ? styles.draggingCard : ""}`}
              >
                <TaskCard
                  task={task}
                  projectName={
                    projects.find((project) => project.id === task.projectId)?.name ?? "Project"
                  }
                  epicTitle={task.epicId && epicTitles?.get(task.epicId)}
                  selected={selectedId === task.id || selectedCards.has(task.id)}
                  showStatus={!inLanding && agentStatuses.has(task.status)}
                  running={runningTaskIds.has(task.id)}
                  cli={cliTaskIds.has(task.id)}
                  activityPreview={activityPreviews.get(task.id)}
                  workspace={workspace}
                  showTerminalIndicator={terminalTaskIds?.has(task.id) ?? false}
                  showWarmCacheIndicator={showWarmCacheIndicators}
                  draggable={!busy}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(taskDragType, task.id);
                    event.dataTransfer.effectAllowed = "move";
                    const ids = selectedCards.has(task.id) ? selectedCards : new Set([task.id]);
                    setDragSource({ id: task.id, columnId: item.id, ids });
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
              </div>
            );
          })}
          {items.length === 0 && (
            <p className={styles.emptyColumn}>{isStart ? "Ideas start here" : "No tasks"}</p>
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
      {columnStacks(layout.columns).map((stack) => {
        const [first, ...below] = stack.map((item) => ({ id: item.id, view: column(item) }));
        const shown = [first!, ...below].filter(({ view }) => view !== null);
        if (shown.length === 0) return null;
        return stack.length === 1 ? (
          first!.view
        ) : (
          <div key={first!.id} className={styles.columnStack}>
            {shown.map(({ view }) => view)}
          </div>
        );
      })}
    </div>
  );
}
