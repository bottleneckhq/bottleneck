import type { TaskStatus } from "#schema";

import styles from "../App.module.css";
import { statusLabels } from "./task-display";

/**
 * An uppercase status pill. Its color comes from the theme's status tokens. A board column shows
 * its own name in the color it was given.
 */
export function StatusBadge({ status, label }: { status: TaskStatus; label?: string }) {
  return (
    <span className={styles.badge} data-status={status}>
      {status === "working" && <span className={styles.pulse} aria-hidden="true" />}
      {label ?? statusLabels[status]}
    </span>
  );
}
