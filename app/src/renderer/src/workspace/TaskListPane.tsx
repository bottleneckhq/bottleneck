import { useMemo } from "react";

import { useOpenInTab } from "../board/open-reference";
import { TaskCard } from "../board/TaskCard";
import { compareBoardTasks, epicTitlesById } from "../board/task-display";
import type { BoardState } from "../board/use-board";
import styles from "./Workspace.module.css";

export function TaskListPane({
  board: {
    tasks,
    epics,
    projects,
    runningTaskIds,
    cliTaskIds,
    activityPreviews,
    waitingFor,
    cardWorkspaces,
  },
  terminalTaskIds,
  onOpenTask,
  onOpenEpic,
}: {
  board: Pick<
    BoardState,
    | "tasks"
    | "epics"
    | "projects"
    | "runningTaskIds"
    | "cliTaskIds"
    | "activityPreviews"
    | "waitingFor"
    | "cardWorkspaces"
  >;
  terminalTaskIds?: ReadonlySet<string> | undefined;
  onOpenTask: (id: string) => void;
  onOpenEpic: (id: string) => void;
}) {
  const recent = useMemo(() => [...tasks].sort(compareBoardTasks), [tasks]);
  const epicTitles = useMemo(() => epicTitlesById(epics), [epics]);
  const openInTab = useOpenInTab();
  const projectNames = useMemo(
    () => new Map(projects.map(({ id, name }) => [id, name])),
    [projects],
  );

  return (
    <section className={styles.taskListPane} aria-label="Task List" tabIndex={-1} data-pane-focus>
      {recent.length ? (
        <ol className={styles.taskList}>
          {recent.map((task) => (
            <li key={task.id}>
              <TaskCard
                task={task}
                projectName={projectNames.get(task.projectId) ?? "Project"}
                epicTitle={task.epicId && epicTitles.get(task.epicId)}
                onOpenEpic={onOpenEpic}
                selected={false}
                showStatus
                running={runningTaskIds.has(task.id)}
                cli={cliTaskIds.has(task.id)}
                activityPreview={activityPreviews.get(task.id)}
                workspace={cardWorkspaces.get(task.id)}
                waitingFor={waitingFor.get(task.id)}
                showTerminalIndicator={terminalTaskIds?.has(task.id) ?? false}
                onClick={(event) => {
                  if (!openInTab(event, { kind: "task", id: task.id })) onOpenTask(task.id);
                }}
              />
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.status} role="status">
          No tasks yet
        </p>
      )}
    </section>
  );
}
