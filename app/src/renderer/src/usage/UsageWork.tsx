import type { Project, Task } from "#schema";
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
  sumUsage,
  usageByTask,
  type UsageMetric,
  type UsageRange,
  type UsageReport,
} from "./usage-data";
import styles from "./Usage.module.css";

const rangeNames: Record<UsageRange, string> = {
  "24h": "24 hours",
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
};
/** More blocks than this would be too thin to tell apart. */
const maxBlocks = 6;
const unlinkedHint =
  "Sessions with no task on the board: ones started elsewhere that Bottleneck does not track, Bot chats, and archived tasks";

/** Which projects and tasks used the most. */
export function UsageWork({
  report,
  tasks,
  projects,
  metric,
  onOpenTask,
}: {
  report: UsageReport;
  tasks: Task[];
  projects: Project[];
  metric: UsageMetric;
  onOpenTask: (id: string) => void;
}) {
  const [chosenProject, setChosenProject] = useState<string | null>(null);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const { tasks: used, unlinked } = usageByTask(report.usage, metric, (id) => tasksById.has(id));
  const rows = used.map((usage) => ({ ...usage, task: tasksById.get(usage.taskId)! }));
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
  const values = rows.map((row) => metricValue(row, metric));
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
        <div className={`${styles.taskRow} ${styles.taskHead}`} aria-hidden="true">
          <span />
          <span>Task</span>
          <span>Project</span>
          <span>Status</span>
          <span>Tokens</span>
          <span>Cost</span>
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
                    <span className={`${styles.cut} ${styles.dim}`}>
                      {projectNames.get(task.projectId) ?? "Project"}
                    </span>
                    <span>
                      <StatusBadge status={task.status} />
                    </span>
                    <span className={styles.dim}>{formatTokens(row.tokenCount)}</span>
                    <span>{formatCost(row.cost)}</span>
                  </button>
                  {open && (
                    <div className={styles.taskDetail}>
                      <ul className={styles.modelLines}>
                        {models.map((item) => (
                          <li key={item.key}>
                            <span className={styles.provider}>
                              <ProviderMark provider={item.provider} />
                              <span className={styles.cut}>{item.model}</span>
                            </span>
                            <span className={styles.dim}>
                              {formatShare(item.cachedTokens, item.tokenCount)} cached
                            </span>
                            <span className={styles.dim}>{formatTokens(item.tokenCount)}</span>
                            <span>{formatCost(item.cost)}</span>
                          </li>
                        ))}
                      </ul>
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
