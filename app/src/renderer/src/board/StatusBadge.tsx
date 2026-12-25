import type { TaskStatus } from "#schema";

import styles from "../App.module.css";
import { statusLabels } from "./task-display";

/** An uppercase status pill. Its color comes from the theme's status tokens. */
export function StatusBadge({ status }: { status: TaskStatus }) {
  return (
    <span className={styles.badge} data-status={status}>
      {status === "working" && <span className={styles.pulse} aria-hidden="true" />}
      {statusLabels[status]}
    </span>
  );
}
