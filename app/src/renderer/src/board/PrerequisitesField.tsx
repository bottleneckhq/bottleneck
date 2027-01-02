import type { Task } from "#schema";
import { useMemo } from "react";

import { MAX_PREREQUISITES } from "#api";
import { reaches } from "../../../shared/task-dependencies";
import styles from "../App.module.css";
import { EpicTaskPicker } from "./EpicTaskPicker";
import { CloseIcon } from "./icons";
import { StatusBadge } from "./StatusBadge";

/** Chooses the tasks to finish before this one. */
export function PrerequisitesField({
  task,
  tasks,
  value,
  disabled,
  onChange,
}: {
  task: Task;
  tasks: readonly Task[];
  value: readonly string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const byId = useMemo(() => new Map(tasks.map((item) => [item.id, item])), [tasks]);
  // Archived ones no longer count, so they aren't listed.
  const chosen = value.flatMap((id) => byId.get(id) ?? []);
  const choices = useMemo(
    () =>
      tasks.filter(
        (item) =>
          item.projectId === task.projectId &&
          item.status !== "done" &&
          !value.includes(item.id) &&
          // One that needs this task would leave both waiting for each other.
          !reaches(item.id, task.id, (id) => byId.get(id)?.dependsOn ?? []),
      ),
    [tasks, byId, task.id, task.projectId, value],
  );
  return (
    <div className={styles.prerequisites} role="group" aria-label="Depends on">
      <span>Depends on</span>
      {chosen.length > 0 && (
        <ul>
          {chosen.map((item) => (
            <li key={item.id}>
              <span className={styles.tagText} title={item.title}>
                {item.title}
              </span>
              <StatusBadge status={item.status} />
              <button
                type="button"
                className={styles.iconButton}
                aria-label={`Stop depending on ${item.title}`}
                title="Remove"
                disabled={disabled}
                onClick={() => onChange(chosen.flatMap(({ id }) => (id === item.id ? [] : [id])))}
              >
                <CloseIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      {chosen.length < MAX_PREREQUISITES && (
        <EpicTaskPicker
          label="Search for a task to finish first"
          placeholder="Add a task to finish first…"
          empty="No other tasks to choose"
          tasks={choices}
          disabled={disabled}
          onSelect={(id) => onChange([...chosen.map((item) => item.id), id])}
        />
      )}
    </div>
  );
}
