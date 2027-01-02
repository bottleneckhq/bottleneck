import type { Task } from "#schema";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import styles from "../App.module.css";
import { StatusBadge } from "./StatusBadge";
import { searchTasks } from "./task-search";

export function EpicTaskPicker({
  tasks,
  disabled,
  onSelect,
  label = "Search for an existing task to add",
  placeholder = "Search existing tasks…",
  empty = "No unassigned tasks in this project",
}: {
  tasks: readonly Task[];
  disabled: boolean;
  onSelect: (id: string) => void;
  label?: string;
  placeholder?: string;
  /** Shown when there are no tasks to search. */
  empty?: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string>();
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const expanded = open && !disabled;
  const matches = expanded ? searchTasks(tasks, query) : [];
  const highlighted = Math.max(
    0,
    matches.findIndex((task) => task.id === highlightedId),
  );
  const activeTask = matches[highlighted];

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeTask?.id, query]);

  function select(task: Task) {
    setOpen(false);
    setQuery("");
    setHighlightedId(undefined);
    onSelect(task.id);
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!expanded) {
        setOpen(true);
        return;
      }
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = matches[(highlighted + step + matches.length) % matches.length];
      if (next) setHighlightedId(next.id);
    } else if (event.key === "Enter" && expanded) {
      event.preventDefault();
      if (activeTask) select(activeTask);
    }
  }

  return (
    <div className={styles.epicTaskPicker}>
      <input
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={activeTask ? `${listId}-${activeTask.id}` : undefined}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={query}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlightedId(undefined);
          setOpen(true);
        }}
        onKeyDown={navigate}
      />
      {expanded && (
        <div className={styles.epicTaskSuggestions}>
          <div
            id={listId}
            ref={list}
            className={styles.menuList}
            role="listbox"
            aria-label="Existing tasks"
          >
            {matches.map((task) => (
              <button
                key={task.id}
                id={`${listId}-${task.id}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={task.id === activeTask?.id}
                data-highlighted={task.id === activeTask?.id}
                className={styles.menuItem}
                title={task.title}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => setHighlightedId(task.id)}
                onClick={() => select(task)}
              >
                <span>{task.title}</span>
                <StatusBadge status={task.status} />
              </button>
            ))}
          </div>
          {matches.length === 0 && (
            <p className={styles.menuEmpty} role="status">
              {tasks.length ? "No matching tasks" : empty}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
