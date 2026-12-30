import { useState } from "react";

import type { BoardState } from "./use-board";
import { errorMessage } from "./task-display";
import styles from "../App.module.css";
import {
  maxToastDuration,
  minToastDuration,
  validToastDuration,
  type ToastDurationState,
} from "../toasts/use-toast-duration";

const toastActions = [
  ["Work finished", "An agent finishes and its task is ready for review."],
  ["Agent needs attention", "An agent needs input, permission, sign-in, or a budget decision."],
  ["Task queued", "A task is queued to run or retry."],
  ["Task moved", "A task moves to another board column or changes status."],
  ["Task done", "A task moves to Done."],
  ["Task archived", "A task is archived from Task Detail."],
  ["Merge started", "A task's changes begin merging."],
  ["Merge completed", "A task's changes are merged."],
  ["Merge needs attention", "A merge reports a failed check or an error."],
  ["Merge ended", "A merge stops before the changes are merged."],
  ["Draft save failed", "Edits could not be saved when leaving a draft."],
] as const;

export function NotificationsSettings({
  duration,
  board,
}: {
  duration: ToastDurationState;
  board: BoardState;
}) {
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const seconds = Number(draft ?? duration.seconds);
  const disabled = duration.loading || duration.saving;

  return (
    <>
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
              <span>System notifications</span>
              <small>
                Show task titles in desktop alerts when Bottleneck is running in the background.
                Click an alert to open the inbox.
              </small>
            </span>
            <input
              type="checkbox"
              checked={board.systemNotifications}
              disabled={board.busy}
              onChange={(event) => {
                setError(null);
                void board
                  .saveSystemNotifications(event.target.checked)
                  .catch((reason) => setError(errorMessage(reason)));
              }}
            />
          </label>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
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
      <section className={styles.toastActions}>
        <h4>When toasts appear</h4>
        <ul className={styles.agentSettingsCard}>
          {toastActions.map(([label, description]) => (
            <li key={label} className={styles.limitField}>
              <span className={styles.agentModeText}>
                <span>{label}</span>
                <small>{description}</small>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
