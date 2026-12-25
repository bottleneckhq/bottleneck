import type { Project, Task } from "#schema";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import styles from "../App.module.css";
import { SearchIcon } from "./icons";
import { Modal } from "./Modal";
import { StatusBadge } from "./StatusBadge";
import { searchTasks } from "./task-display";

/** Task search over the current page, limited to the project or group filter when one is set. */
export function SearchDialog({
  tasks,
  projects,
  scope,
  showProjects,
  onSelect,
  onClose,
}: {
  tasks: Task[];
  projects: Project[];
  /** The filtered project's or group's name. */
  scope?: string | undefined;
  /** Shows each task's project, for results that can span several. */
  showProjects: boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  // An id, not an index, so the highlight stays on its task when the board reloads.
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const matches = useMemo(() => searchTasks(tasks, query), [tasks, query]);
  const highlighted = Math.max(
    0,
    matches.findIndex((task) => task.id === highlightedId),
  );
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  useEffect(() => {
    list.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: "nearest" });
  }, [highlighted, query]);

  function navigate(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = matches[(highlighted + step + matches.length) % matches.length];
      if (next) setHighlightedId(next.id);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const task = matches[highlighted];
      if (task) onSelect(task.id);
    }
  }

  return (
    <Modal
      title="Search tasks"
      busy={false}
      onClose={onClose}
      className={styles.searchModal}
      initialFocusRef={input}
    >
      <label className={styles.search}>
        <SearchIcon />
        <input
          ref={input}
          role="combobox"
          aria-label="Search tasks"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={matches.length > 0 ? `${listId}-${highlighted}` : undefined}
          placeholder={scope ? `Search tasks in ${scope}…` : "Search tasks…"}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlightedId(null);
          }}
          onKeyDown={navigate}
        />
      </label>
      <div
        id={listId}
        ref={list}
        className={`${styles.menuList} ${styles.searchResults}`}
        role="listbox"
        aria-label="Matching tasks"
      >
        {matches.map((task, index) => (
          <button
            key={task.id}
            id={`${listId}-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={index === highlighted}
            data-highlighted={index === highlighted}
            className={styles.menuItem}
            // Keeps focus in the search field.
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setHighlightedId(task.id)}
            onClick={() => onSelect(task.id)}
          >
            <span>{task.title}</span>
            <span className={styles.searchMeta}>
              {showProjects && (
                <span className={styles.searchProject}>
                  {projectNames.get(task.projectId) ?? "Project"}
                </span>
              )}
              <StatusBadge status={task.status} />
            </span>
          </button>
        ))}
      </div>
      {matches.length === 0 && (
        <p className={styles.searchEmpty} role="status">
          {query.trim() ? "No matching tasks" : "No tasks yet"}
        </p>
      )}
    </Modal>
  );
}
