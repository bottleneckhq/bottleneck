import { taskStatuses, type Task } from "#schema";

import styles from "../App.module.css";
import { StatusBadge } from "./StatusBadge";

/** How many of these tasks are in each status, leaving out empty ones. */
export function StatusCounts({ tasks }: { tasks: readonly Task[] }) {
  if (tasks.length === 0) return <span className={styles.help}>No tasks yet</span>;
  return (
    <div className={styles.projectStatuses}>
      {taskStatuses.map((status) => {
        const count = tasks.filter((task) => task.status === status).length;
        return (
          count > 0 && (
            <span key={status} className={styles.projectStatus}>
              <StatusBadge status={status} />
              <span className={styles.count}>{count}</span>
            </span>
          )
        );
      })}
    </div>
  );
}
