import { useState } from "react";

import styles from "../App.module.css";
import {
  maxToastDuration,
  minToastDuration,
  validToastDuration,
  type ToastDurationState,
} from "../toasts/use-toast-duration";

export function NotificationsSettings({ duration }: { duration: ToastDurationState }) {
  const [draft, setDraft] = useState<string | null>(null);
  const seconds = Number(draft ?? duration.seconds);
  const disabled = duration.loading || duration.saving;

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        void duration.save(seconds);
      }}
    >
      <div className={styles.agentSettingsCard}>
        <label className={styles.limitField}>
          <span className={styles.agentModeText}>
            <span>Toast duration (seconds)</span>
            <small>How long toast messages stay on screen before closing.</small>
          </span>
          <input
            type="number"
            min={minToastDuration}
            max={maxToastDuration}
            step={1}
            required
            disabled={disabled}
            value={draft ?? duration.seconds}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
      </div>
      {duration.error && (
        <p className={styles.error} role="alert">
          {duration.error}
        </p>
      )}
      <div className={styles.formFooter}>
        <button
          type="submit"
          className={styles.primary}
          disabled={disabled || !validToastDuration(seconds) || seconds === duration.seconds}
        >
          {duration.saving ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}
