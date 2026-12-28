import { GENERAL_PROJECT_ID, taskStatuses, type Project, type Task } from "#schema";
import { useEffect, useMemo, useState } from "react";

import type { ProjectPaths } from "../../../shared/ipc";

import styles from "../App.module.css";
import type { TaskActivityPreview } from "./activity-preview";
import { CloseIcon, GearIcon } from "./icons";
import { ProjectEpics } from "./ProjectEpics";
import { StatusBadge } from "./StatusBadge";
import { TaskCard } from "./TaskCard";
import { compareBoardTasks, epicTitlesById } from "./task-display";
import type { CardWorkspace } from "./use-workspaces";

const RECENT_TASKS_PAGE_SIZE = 24;

const formatDate = (value: number) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(value);

/** The project page: an overview, task status counts, and recent tasks. */
export function ProjectDetail({
  project,
  tasks,
  runningTaskIds,
  cliTaskIds,
  activityPreviews,
  cardWorkspaces,
  terminalTaskIds,
  onClose,
  onShowOnBoard,
  onEdit,
  onSelectTask,
  initialEpicId,
  onOpenEpic,
  onEpicsChange,
}: {
  project: Project;
  /** This project's tasks. */
  tasks: Task[];
  runningTaskIds: ReadonlySet<string>;
  cliTaskIds: ReadonlySet<string>;
  activityPreviews: ReadonlyMap<string, TaskActivityPreview>;
  terminalTaskIds?: ReadonlySet<string> | undefined;
  cardWorkspaces: ReadonlyMap<string, CardWorkspace>;
  onClose: () => void;
  onShowOnBoard: () => void;
  /** Absent for General, which Bottleneck manages. */
  onEdit?: (() => void) | undefined;
  onSelectTask: (id: string) => void;
  initialEpicId?: string | undefined;
  onOpenEpic?: ((id: string | undefined) => void) | undefined;
  onEpicsChange?: (() => void) | undefined;
}) {
  const [visibleCount, setVisibleCount] = useState(RECENT_TASKS_PAGE_SIZE);
  const regular = useMemo(() => tasks.filter((task) => !task.epic), [tasks]);
  const epicTitles = useMemo(() => epicTitlesById(tasks), [tasks]);
  const recent = useMemo(() => [...regular].sort(compareBoardTasks), [regular]);
  const statusCounts = taskStatuses
    .map((status) => ({ status, count: regular.filter((task) => task.status === status).length }))
    .filter(({ count }) => count > 0);
  const lastActivity = recent[0]?.updatedAt;
  const [paths, setPaths] = useState<ProjectPaths | null>(null);
  // Edits bump updatedAt, so this also picks up changed paths.
  useEffect(() => {
    let current = true;
    window.bottleneck
      .projectPaths(project.id)
      .then((next) => current && setPaths(next))
      .catch(() => current && setPaths(null));
    return () => {
      current = false;
    };
  }, [project.id, project.updatedAt]);

  return (
    <section className={styles.detail} aria-label={`${project.name} project`}>
      <div className={styles.detailScroll}>
        <div className={styles.projectPage}>
          <header className={styles.detailHeader}>
            <div className={styles.projectHeading}>
              <span className={styles.projectEyebrow}>Project</span>
              <h2 className={styles.detailTitle}>{project.name}</h2>
              {project.id === GENERAL_PROJECT_ID ? (
                <p className={styles.help}>Tasks that run outside a repository.</p>
              ) : (
                paths && <code className={styles.projectPath}>{paths.repoPath}</code>
              )}
            </div>
            <div className={styles.detailHeaderActions}>
              <button onClick={onShowOnBoard}>Show on board</button>
              {onEdit && (
                <button
                  className={styles.iconButton}
                  aria-label="Edit project"
                  title="Edit project"
                  onClick={onEdit}
                >
                  <GearIcon />
                </button>
              )}
              <button
                className={styles.iconButton}
                aria-label="Close project"
                title="Close (Esc or ⌘W)"
                onClick={onClose}
              >
                <CloseIcon />
              </button>
            </div>
          </header>

          <section className={styles.projectCard}>
            <h3>Overview</h3>
            <dl className={styles.projectData}>
              <div>
                <dt>Created</dt>
                <dd>{formatDate(project.createdAt)}</dd>
              </div>
              <div>
                <dt>Tasks</dt>
                <dd>{regular.length}</dd>
              </div>
              <div>
                <dt>Last activity</dt>
                <dd>{lastActivity === undefined ? "None yet" : formatDate(lastActivity)}</dd>
              </div>
              {project.id !== GENERAL_PROJECT_ID && (
                <div>
                  <dt>Default branch</dt>
                  <dd>{project.defaultBranch ?? "Repository default"}</dd>
                </div>
              )}
            </dl>
          </section>

          {paths && paths.extraDirectoryPaths.length > 0 && (
            <section className={styles.projectCard}>
              <h3>Additional directories</h3>
              <ul className={styles.projectDirectories}>
                {paths.extraDirectoryPaths.map((directory) => (
                  <li key={directory}>
                    <code className={styles.projectPath}>{directory}</code>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className={styles.projectCard}>
            <h3>Task status</h3>
            <div className={styles.projectStatuses}>
              {statusCounts.length === 0 ? (
                <span className={styles.help}>No tasks yet</span>
              ) : (
                statusCounts.map(({ status, count }) => (
                  <span key={status} className={styles.projectStatus}>
                    <StatusBadge status={status} />
                    <span className={styles.count}>{count}</span>
                  </span>
                ))
              )}
            </div>
          </section>

          <ProjectEpics
            project={project}
            tasks={tasks}
            initialEpicId={initialEpicId}
            onOpenEpic={onOpenEpic}
            onSelectTask={onSelectTask}
            onChange={onEpicsChange}
          />

          <section className={styles.projectRecent}>
            <div className={styles.projectSectionHeading}>
              <div>
                <h3>Recent tasks</h3>
                <p className={styles.help}>Newest activity first</p>
              </div>
              <span className={styles.count}>{recent.length} total</span>
            </div>
            {recent.slice(0, visibleCount).map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                epicTitle={task.epicId && epicTitles.get(task.epicId)}
                selected={false}
                running={runningTaskIds.has(task.id)}
                cli={cliTaskIds.has(task.id)}
                activityPreview={activityPreviews.get(task.id)}
                workspace={cardWorkspaces.get(task.id)}
                showTerminalIndicator={terminalTaskIds?.has(task.id) ?? false}
                onClick={() => onSelectTask(task.id)}
              />
            ))}
            {recent.length === 0 && <p className={styles.emptyColumn}>No tasks yet</p>}
            {visibleCount < recent.length && (
              <button
                className={styles.projectLoadMore}
                onClick={() => setVisibleCount((count) => count + RECENT_TASKS_PAGE_SIZE)}
              >
                Load more tasks
              </button>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
