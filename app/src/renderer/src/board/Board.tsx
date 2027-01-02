import type { BoardColumn, BoardLayout, Project, Task, TaskStatus } from "#schema";
import { useState } from "react";

import styles from "../App.module.css";
import {
  columnStacks,
  columnVisibility,
  findColumn,
  resolveColumn,
} from "../../../shared/board-layout";
import type { TaskActivityPreview } from "./activity-preview";
import { noCards, selectCard } from "./card-selection";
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
  layoutFor = () => layout,
  tasks,
  projects,
  epicTitles,
  runningTaskIds,
  cliTaskIds,
  activityPreviews,
  waitingFor,
  cardWorkspaces,
  terminalTaskIds,
  showWarmCacheIndicators = false,
  busy,
  onSelect,
  onOpenEpic,
  onMove,
  onCreate,
  onEditColumn,
}: {
  /** The columns to show, from every workflow in view. */
  layout: BoardLayout;
  /** The layout that a project's cards follow. */
  layoutFor?: (projectId: string) => BoardLayout;
  tasks: Task[];
  projects: Project[];
  /** Epic titles by epic id. */
  epicTitles?: ReadonlyMap<string, string>;
  runningTaskIds: ReadonlySet<string>;
  cliTaskIds: ReadonlySet<string>;
  activityPreviews: ReadonlyMap<string, TaskActivityPreview>;
  /** The unfinished tasks that each draft with a known order waits for. */
  waitingFor?: ReadonlyMap<string, readonly Task[]>;
  terminalTaskIds?: ReadonlySet<string> | undefined;
  cardWorkspaces?: ReadonlyMap<string, CardWorkspace>;
  showWarmCacheIndicators?: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onOpenEpic: (id: string) => void;
  onMove: (tasks: Task[], columnId: string) => Promise<void>;
  onCreate: () => void;
  onEditColumn: (columnId: string) => void;
}) {
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [selection, setSelection] = useState(noCards);
  const selectedCards = selection.ids;
  /** Collapsed columns the user opened. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [dragSource, setDragSource] = useState<{
    id: string;
    columnId: string;
    ids: ReadonlySet<string>;
  } | null>(null);

  const selectedTasks = tasks.filter(({ id }) => selectedCards.has(id));
  if (selectedTasks.length !== selectedCards.size)
    setSelection({ ...selection, ids: new Set(selectedTasks.map(({ id }) => id)) });

  const columnIds = new Map(
    tasks.map((task) => [task.id, resolveColumn(layoutFor(task.projectId), task).id]),
  );
  /** Whether every card being dragged has this column in its workflow. */
  const accepts = (columnId: string) =>
    tasks.every(
      ({ id, projectId }) =>
        !dragSource?.ids.has(id) || findColumn(layoutFor(projectId), columnId) !== undefined,
    );

  function clearDrag() {
    setDropTarget(null);
    setDragSource(null);
  }

  // A refresh can remove the source button before it receives dragend.
  if (dragSource && columnIds.get(dragSource.id) !== dragSource.columnId) clearDrag();

  // A column that collapses when empty does so again after its cards leave, even if it was opened.
  const filled = layout.columns.filter(
    ({ id, show }) =>
      show === "collapsedWhenEmpty" && opened.has(id) && [...columnIds.values()].includes(id),
  );
  if (filled.length > 0)
    setOpened(new Set([...opened].filter((id) => !filled.some((item) => item.id === id))));

  function setOpen(id: string, open: boolean) {
    setOpened((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** A column's cards in order, and how much of the column shows. */
  function columnView(item: BoardColumn) {
    const items = tasks.filter(({ id }) => columnIds.get(id) === item.id).sort(compareBoardTasks);
    const visibility = columnVisibility(item.show, items.length);
    return {
      items,
      visibility: visibility === "collapsed" && opened.has(item.id) ? "full" : visibility,
    };
  }

  /** The cards on screen, column by column, which is the order a range follows. */
  function cardOrder() {
    return layout.columns.flatMap((item) => {
      const { items, visibility } = columnView(item);
      return visibility === "full" ? items.map(({ id }) => id) : [];
    });
  }

  function column(item: BoardColumn) {
    const { items, visibility } = columnView(item);
    if (visibility === "absent") return null;
    const collapsible = columnVisibility(item.show, items.length) === "collapsed";
    const isStart = item.id === layout.landing.draft;
    const refuses = dragSource && !accepts(item.id) ? styles.refusesCards : "";
    const dropHandlers = {
      onDragOver: (event: React.DragEvent) => {
        if (
          !busy &&
          dragSource &&
          accepts(item.id) &&
          event.dataTransfer.types.includes(taskDragType)
        ) {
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
        if (busy || !accepts(item.id)) return;
        const moving = tasks.filter(
          (task) => dragSource.ids.has(task.id) && columnIds.get(task.id) !== item.id,
        );
        if (moving.length === 0) return;
        setSelection(noCards);
        void onMove(moving, item.id);
      },
    };

    if (visibility === "collapsed") {
      const cards = `${items.length} ${items.length === 1 ? "card" : "cards"}`;
      return (
        <section
          key={item.id}
          className={`${styles.column} ${styles.columnRail} ${dropTarget === item.id ? styles.dropTarget : refuses}`}
          aria-label={item.name}
          data-status={item.tone}
          {...dropHandlers}
        >
          <button
            type="button"
            aria-label={`Show ${item.name}, ${cards}`}
            title={`${item.name} is collapsed. Click to expand it.`}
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
        className={`${styles.column} ${dropTarget === item.id ? styles.dropTarget : refuses}`}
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
            {collapsible && (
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
          {items.map((task) => {
            const workspace = cardWorkspaces?.get(task.id);
            const inLanding = layoutFor(task.projectId).landing[task.status] === item.id;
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
                  onOpenEpic={(id) => {
                    setSelection(noCards);
                    onOpenEpic(id);
                  }}
                  selected={selectedCards.has(task.id)}
                  showStatus={!inLanding && agentStatuses.has(task.status)}
                  running={runningTaskIds.has(task.id)}
                  cli={cliTaskIds.has(task.id)}
                  activityPreview={activityPreviews.get(task.id)}
                  workspace={workspace}
                  waitingFor={waitingFor?.get(task.id)}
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
                    const range = event.shiftKey;
                    const toggle = event.metaKey || event.ctrlKey;
                    if (range || toggle) {
                      setSelection(selectCard(selection, cardOrder(), task.id, { range, toggle }));
                    } else {
                      setSelection(noCards);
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
          selection !== noCards &&
          event.target instanceof Element &&
          !event.target.closest("button")
        )
          setSelection(noCards);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && selectedCards.size) {
          event.preventDefault();
          setSelection(noCards);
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
