import { taskStatuses, type Project, type Task } from "#schema";
import { useState } from "react";

import { ProviderMark } from "../board/icons";
import { StatusBadge } from "../board/StatusBadge";
import {
  byMetric,
  formatCost,
  formatShare,
  formatTokens,
  formatUsage,
  groupBy,
  largestHalf,
  metricValue,
  rangeNames,
  sumUsage,
  usageByTask,
  type TaskUsage,
  type UsageMetric,
  type UsageReport,
} from "./usage-data";
import styles from "./Usage.module.css";
import { ModelLines } from "./ModelLines";

/** More blocks than this would be too thin to tell apart. */
const maxBlocks = 6;
const unlinkedHint =
  "Sessions with no task on the board: ones started elsewhere that Bottleneck does not track, Bot chats, and archived tasks";

type Column = "task" | "project" | "status" | UsageMetric;
const columns: { value: Column; label: string }[] = [
  { value: "task", label: "Task" },
  { value: "project", label: "Project" },
  { value: "status", label: "Status" },
  { value: "tokens", label: "Tokens" },
  { value: "cost", label: "Cost" },
];
export interface TaskSort {
  column: Column;
  descending: boolean;
}
interface TaskRow extends TaskUsage {
  task: Pick<Task, "title" | "status">;
  project: string;
}

/** Tasks in a column's order. Ties keep the order given, whichever way the column goes. */
export function sortTasks<T extends TaskRow>(
  rows: readonly T[],
  { column, descending }: TaskSort,
): T[] {
  const compare = (a: T, b: T): number => {
    if (column === "task") return a.task.title.localeCompare(b.task.title);
    if (column === "project") return a.project.localeCompare(b.project);
    if (column === "status")
      return taskStatuses.indexOf(a.task.status) - taskStatuses.indexOf(b.task.status);
    return -byMetric(column)(a, b);
  };
  return [...rows].sort((a, b) => (descending ? compare(b, a) : compare(a, b)));
}

/** Which projects and tasks used the most. */
export function UsageWork({
  report,
  tasks,
  projects,
  onOpenTask,
}: {
  report: UsageReport;
  tasks: Task[];
  projects: Project[];
  onOpenTask: (id: string) => void;
}) {
  const [chosenProject, setChosenProject] = useState<string | null>(null);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [sort, setSort] = useState<TaskSort>({ column: "cost", descending: true });
  /** What the bars and shares go by: the last of these two columns to be sorted. */
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const sortBy = (column: Column) => {
    const measure = column === "tokens" || column === "cost";
    if (measure) setMetric(column);
    // Figures start with the largest, and words with A.
    setSort({ column, descending: sort.column === column ? !sort.descending : measure });
  };
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const { tasks: used, unlinked } = usageByTask(report.usage, metric, (id) => tasksById.has(id));
  const rows = sortTasks(
    used.map((usage) => {
      const task = tasksById.get(usage.taskId)!;
      return { ...usage, task, project: projectNames.get(task.projectId) ?? "Project" };
    }),
    sort,
  );
  const total = sumUsage(report.usage);
  const whole = metricValue(total, metric);
  if (total.tokenCount === 0)
    return <p className={styles.dim}>No usage recorded on this device in this time.</p>;

  const byProject = [...groupBy(report.usage, (row) => tasksById.get(row.taskId ?? "")?.projectId)]
    .flatMap(([id, members]) => (id ? [{ id, ...sumUsage(members) }] : []))
    .sort(byMetric(metric));
  const others = byProject.slice(maxBlocks);
  const otherValue = others.reduce((sum, item) => sum + metricValue(item, metric), 0);
  // The chosen project can have no use in another range.
  const project = byProject.some(({ id }) => id === chosenProject) ? chosenProject : null;
  const values = used.map((row) => metricValue(row, metric));
  const half = largestHalf(values, whole);
  const largest = values[0] || 1;

  return (
    <>
      <p className={styles.sentence}>
        In the past {rangeNames[report.range]} your agents used{" "}
        <strong>
          {formatUsage(total, metric)}
          {metric === "tokens" && " tokens"}
        </strong>
        .{" "}
        {half ? (
          <>
            {half.count === 1 ? (
              <strong>One task</strong>
            ) : (
              <>
                The top <strong>{half.count} tasks</strong>
              </>
            )}{" "}
            made up <strong>{formatShare(half.sum, whole)}</strong> of it.
          </>
        ) : (
          <>
            Tasks on your board made up{" "}
            <strong>{formatShare(whole - metricValue(unlinked, metric), whole)}</strong> of it.
          </>
        )}
      </p>
      <div className={styles.projects} role="group" aria-label="Show one project">
        {byProject.slice(0, maxBlocks).map((item) => {
          const name = projectNames.get(item.id) ?? "Project";
          const share = formatShare(metricValue(item, metric), whole);
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.id === project}
              aria-label={`${name}, ${share}`}
              title={`${name}: ${formatUsage(item, metric)}, ${share}`}
              style={{ flexGrow: metricValue(item, metric) / (whole || 1) }}
              onClick={() => setChosenProject(item.id === project ? null : item.id)}
            >
              <span className={styles.cut}>{name}</span>
              <span>{share}</span>
            </button>
          );
        })}
        {otherValue > 0 && (
          <div
            style={{ flexGrow: otherValue / whole }}
            title={`${others.length} more projects: ${formatShare(otherValue, whole)}`}
          >
            <span className={styles.cut}>{others.length} more</span>
            <span>{formatShare(otherValue, whole)}</span>
          </div>
        )}
        {metricValue(unlinked, metric) > 0 && (
          <div
            data-unlinked=""
            style={{ flexGrow: metricValue(unlinked, metric) / whole }}
            title={unlinkedHint}
          >
            <span className={styles.cut}>No task</span>
            <span>{formatShare(metricValue(unlinked, metric), whole)}</span>
          </div>
        )}
      </div>
      <div>
        <div
          className={`${styles.taskRow} ${styles.taskHead}`}
          role="group"
          aria-label="Sort tasks by"
        >
          <span />
          {columns.map(({ value, label }) => {
            const sorted = sort.column === value;
            const order = sort.descending ? "descending" : "ascending";
            return (
              <button
                key={value}
                type="button"
                aria-pressed={sorted}
                aria-label={sorted ? `${label}, ${order}` : label}
                onClick={() => sortBy(value)}
              >
                {label}
                {sorted && <span aria-hidden="true">{sort.descending ? "↓" : "↑"}</span>}
              </button>
            );
          })}
        </div>
        <ul className={styles.tasks}>
          {rows
            .filter((row) => !project || row.task.projectId === project)
            .map((row) => {
              const { task, models } = row;
              const open = openTask === task.id;
              return (
                <li key={task.id}>
                  <button
                    type="button"
                    className={styles.taskRow}
                    aria-expanded={open}
                    onClick={() => setOpenTask(open ? null : task.id)}
                  >
                    <i
                      className={styles.taskBar}
                      style={{ width: `${(metricValue(row, metric) / largest) * 100}%` }}
                    />
                    <ProviderMark provider={models[0]!.provider} />
                    <span className={styles.cut} title={task.title}>
                      {task.title}
                    </span>
                    <span className={`${styles.cut} ${styles.dim}`}>{row.project}</span>
                    <span>
                      <StatusBadge status={task.status} />
                    </span>
                    <span className={styles.dim}>{formatTokens(row.tokenCount)}</span>
                    <span>{formatCost(row.cost)}</span>
                  </button>
                  {open && (
                    <div className={styles.taskDetail}>
                      <ModelLines models={models} />
                      <button type="button" onClick={() => onOpenTask(task.id)}>
                        Open task
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          {!project && unlinked.tokenCount > 0 && (
            <li className={`${styles.taskRow} ${styles.dim}`} title={unlinkedHint}>
              <span />
              <span>Sessions with no task</span>
              <span />
              <span />
              <span>{formatTokens(unlinked.tokenCount)}</span>
              <span>{formatCost(unlinked.cost)}</span>
            </li>
          )}
        </ul>
      </div>
    </>
  );
}
