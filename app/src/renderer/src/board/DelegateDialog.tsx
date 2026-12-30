import { useRef, useState, type FormEvent } from "react";

import type { DelegateEpic } from "../../../shared/delegation";
import styles from "../App.module.css";
import { Modal } from "./Modal";
import { remoteErrorMessage } from "./task-display";

/** The directions in a reply that is the /delegate command, or null for any other reply. */
export function delegateDirections(reply: string): string | null {
  const match = /^\/delegate(?:\s+([\s\S]*))?$/i.exec(reply.trim());
  return match ? (match[1] ?? "") : null;
}

/** Asks how to split a task's work before its agent spends a turn on it. */
export function DelegateDialog({
  directions,
  epicTitle,
  allowsEpics,
  onSend,
  onClose,
}: {
  /** What the user had already typed. */
  directions: string;
  /** The task's own epic, if it has one. */
  epicTitle: string | undefined;
  /** False in General, which has no epics. */
  allowsEpics: boolean;
  onSend: (epic: DelegateEpic, message: string) => Promise<void>;
  onClose: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState(directions);
  const [epic, setEpic] = useState<DelegateEpic>(
    !allowsEpics ? "none" : epicTitle === undefined ? "new" : "current",
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      await onSend(epic, message);
      onClose();
    } catch (reason) {
      setError(remoteErrorMessage(reason));
      setSending(false);
    }
  }

  return (
    <Modal title="Split into draft tasks" busy={sending} onClose={onClose} initialFocusRef={input}>
      <form
        className={styles.form}
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.repeat) return;
          event.preventDefault();
          void submit();
        }}
      >
        <p className={styles.help}>
          The agent proposes a task for each part of the work, with a suggested agent and model. A
          plan waiting for your approval stays here and isn’t implemented. Nothing starts until you
          start it.
        </p>
        <fieldset className={styles.fields} disabled={sending}>
          <label>
            Directions (optional)
            <textarea
              ref={input}
              rows={4}
              maxLength={100_000}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Such as: keep the migration separate"
            />
          </label>
          <label>
            Epic
            <select
              value={epic}
              disabled={!allowsEpics}
              onChange={(event) => setEpic(event.target.value as DelegateEpic)}
            >
              {allowsEpics && <option value="new">New epic</option>}
              {allowsEpics && epicTitle !== undefined && (
                <option value="current">{epicTitle}</option>
              )}
              <option value="none">No epic</option>
            </select>
          </label>
        </fieldset>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <div className={styles.formFooter}>
          <button type="button" disabled={sending} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={styles.primary} disabled={sending}>
            {sending ? "Sending…" : "Create drafts"} <kbd>⌘↵</kbd>
          </button>
        </div>
      </form>
    </Modal>
  );
}
