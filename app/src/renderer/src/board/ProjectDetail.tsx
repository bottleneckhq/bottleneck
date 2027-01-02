import { GENERAL_PROJECT_ID, type Epic, type Project, type Task } from "#schema";
import { useEffect, useMemo, useState } from "react";

import type { ProjectPaths } from "../../../shared/ipc";

import styles from "../App.module.css";
import { useOpenInTab } from "./open-reference";
import type { TaskActivityPreview } from "./activity-preview";
import { CloseIcon, GearIcon } from "./icons";
import { ProjectEpics } from "./ProjectEpics";
import { StatusCounts } from "./StatusCounts";
import { TaskCard } from "./TaskCard";
import { compareBoardTasks, epicTitlesById } from "./task-display";
import type { BoardState } from "./use-board";
import type { CardWorkspace } from "./use-workspaces";

const RECENT_TASKS_PAGE_SIZE = 24;

const formatDate = (value: number) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(value);

/** The project page: an overview, task status counts, and recent tasks. */
export function ProjectDetail({
  project,
  tasks,
  epics,
  runningTaskIds,
  cliTaskIds,
  activityPreviews,
  waitingFor,
  cardWorkspaces,
  terminalTaskIds,
  onClose,
  onShowOnBoard,
  onEdit,
  onSelectTask,
  onOpenEpic,
  onCreateEpic,
}: {
  project: Project;
  /** This project's tasks. */
  tasks: Task[];
  /** This project's epics. */
  epics: Epic[];
  runningTaskIds: ReadonlySet<string>;
  cliTaskIds: ReadonlySet<string>;
  activityPreviews: ReadonlyMap<string, TaskActivityPreview>;
  /** The unfinished tasks that each draft with a known order waits for. */
  waitingFor: ReadonlyMap<string, readonly Task[]>;
  terminalTaskIds?: ReadonlySet<string> | undefined;
  cardWorkspaces: ReadonlyMap<string, CardWorkspace>;
  onClose: () => void;
  onShowOnBoard: () => void;
  /** Absent for General, which Bottleneck manages. */
  onEdit?: (() => void) | undefined;
  onSelectTask: (id: string) => void;
  onOpenEpic: (id: string) => void;
  onCreateEpic: BoardState["createEpic"];
}) {
  const [visibleCount, setVisibleCount] = useState(RECENT_TASKS_PAGE_SIZE);
  const epicTitles = useMemo(() => epicTitlesById(epics), [epics]);
  const recent = useMemo(() => [...tasks].sort(compareBoardTasks), [tasks]);
  const lastActivity = recent[0]?.updatedAt;
  const [paths, setPaths] = useState<ProjectPaths | null>(null);
  const openInTab = useOpenInTab();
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

  const branchOf = (path: string | undefined) => {
    const found = paths?.defaultBranches.find((entry) => entry.path === path);
    if (found?.chosen) return found.chosen;
    return found?.detected ? `${found.detected} (default)` : null;
  };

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
                <dd>{tasks.length}</dd>
              </div>
              <div>
                <dt>Last activity</dt>
                <dd>{lastActivity === undefined ? "None yet" : formatDate(lastActivity)}</dd>
              </div>
              {project.id !== GENERAL_PROJECT_ID && (
                <div>
                  <dt>Default branch</dt>
                  <dd>
                    {branchOf(paths?.repoPath) ?? project.defaultBranch ?? "Repository default"}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          {paths && paths.extraDirectoryPaths.length > 0 && (
            <section className={styles.projectCard}>
              <h3>Additional directories</h3>
              <ul className={styles.projectDirectories}>
                {paths.extraDirectoryPaths.map((directory) => {
                  const branch = branchOf(directory);
                  return (
                    <li key={directory}>
                      <code className={styles.projectPath}>{directory}</code>
                      {branch && <div className={styles.help}>Default branch: {branch}</div>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section className={styles.projectCard}>
            <h3>Task status</h3>
            <StatusCounts tasks={tasks} />
          </section>

          <ProjectEpics
            project={project}
            epics={epics}
            tasks={tasks}
            onOpen={onOpenEpic}
            onCreate={onCreateEpic}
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
                onOpenEpic={onOpenEpic}
                selected={false}
                running={runningTaskIds.has(task.id)}
                cli={cliTaskIds.has(task.id)}
                activityPreview={activityPreviews.get(task.id)}
                workspace={cardWorkspaces.get(task.id)}
                waitingFor={waitingFor.get(task.id)}
                showTerminalIndicator={terminalTaskIds?.has(task.id) ?? false}
                onClick={(event) => {
                  if (!openInTab(event, { kind: "task", id: task.id })) onSelectTask(task.id);
                }}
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
