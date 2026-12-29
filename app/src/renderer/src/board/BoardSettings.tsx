import type { BoardLayout } from "#schema";

import styles from "../App.module.css";
import { describeColumn } from "../../../shared/board-layout";
import { StatusBadge } from "./StatusBadge";

/** Settings → Board: what each column does now, and the way into the editor. */
export function BoardSettings({ layout, onEdit }: { layout: BoardLayout; onEdit: () => void }) {
  return (
    <div className={styles.form}>
      <p className={styles.help}>
        Add, hide, and reorder columns, and choose what happens when a card moves. Every project
        uses the same columns.
      </p>
      <div className={styles.agentSettingsCard}>
        {layout.columns.map((column) => (
          <div key={column.id} className={styles.limitField}>
            <span className={styles.agentModeText}>
              <span>
                <StatusBadge status={column.tone} label={column.name} />
              </span>
              <small>{describeColumn(layout, column)}</small>
            </span>
          </div>
        ))}
      </div>
      <div className={styles.formFooter}>
        <button type="button" className={styles.primary} onClick={onEdit}>
          Edit board
        </button>
      </div>
    </div>
  );
}
