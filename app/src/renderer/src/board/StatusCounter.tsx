import type { Project, Task, TaskStatus } from "#schema";
import { useId, useRef, useState, type ReactNode } from "react";

import styles from "../App.module.css";
import { useTaskIdMenuProps } from "./TaskIdMenu";
import { compareBoardTasks, formatAgo, needsInputLabels, statusLabels } from "./task-display";
import { useCloseOnFrameFocus } from "./use-close-on-frame-focus";

/** A navbar count of the tasks in some statuses, with a dropdown listing them. Hidden at zero. */
export function StatusCounter({
  statuses,
  tasks,
  projects,
  describe,
  icon,
  onSelect,
}: {
  /** The statuses counted, in the order the dropdown lists them. The first sets the color. */
  statuses: TaskStatus[];
  tasks: Task[];
  projects: Project[];
  /** Names the button and its dropdown, such as "2 tasks working". */
  describe: (count: number) => string;
  icon: ReactNode;
  onSelect: (id: string) => void;
}) {
  /** When the dropdown opened, which the listed ages count from; null while closed. */
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const taskIdMenuProps = useTaskIdMenuProps();
  useCloseOnFrameFocus(menu, openedAt !== null);

  const groups = statuses
    .map((status) => ({
      status,
      tasks: tasks.filter((task) => task.status === status).sort(compareBoardTasks),
    }))
    .filter((group) => group.tasks.length > 0);
  const count = groups.reduce((total, group) => total + group.tasks.length, 0);
  if (count === 0) return null;
  const label = describe(count);
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));

  return (
    <div
      onKeyDown={(event) => {
        if (event.key !== "Escape" || openedAt === null || event.nativeEvent.isComposing) return;
        // Only the dropdown closes, not the page under it.
        event.preventDefault();
        menu.current?.hidePopover();
      }}
    >
      <button
        type="button"
        className={styles.pill}
        data-status={statuses[0]}
        popoverTarget={menuId}
        aria-haspopup="dialog"
        aria-label={label}
        title={label}
      >
        {count}
        {icon}
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="dialog"
        aria-label={label}
        // Focusable so Escape still reaches this counter after a click on its background.
        tabIndex={-1}
        className={`${styles.agentMenu} ${styles.statusMenu}`}
        // Before the toggle, so the list is there when the dropdown first shows.
        onBeforeToggle={(event) => setOpenedAt(event.newState === "open" ? Date.now() : null)}
      >
        {openedAt !== null &&
          groups.map((group) => (
            <section key={group.status} aria-label={statusLabels[group.status]}>
              <h3 className={styles.statusMenuHeading} data-status={group.status}>
                {statusLabels[group.status]}
                <span className={styles.menuCount}>{group.tasks.length}</span>
              </h3>
              {group.tasks.map((task) => (
                <button
                  key={task.id}
                  type="button"
                  className={styles.statusMenuTask}
                  {...taskIdMenuProps(task.id)}
                  onClick={() => {
                    menu.current?.hidePopover();
                    onSelect(task.id);
                  }}
                >
                  <span className={styles.statusMenuTitle} title={task.title}>
                    {task.title}
                  </span>
                  <span className={styles.statusMenuMeta}>
                    <span>
                      {[
                        projectNames.get(task.projectId) ?? "Project",
                        task.status === "needs_input" &&
                          task.needsInputReason &&
                          needsInputLabels[task.needsInputReason],
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <time dateTime={new Date(task.updatedAt).toISOString()}>
                      {formatAgo(task.updatedAt, openedAt)}
                    </time>
                  </span>
                </button>
              ))}
            </section>
          ))}
      </div>
    </div>
  );
}
