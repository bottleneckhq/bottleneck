import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import styles from "../App.module.css";
import { focusFrame } from "../mods/ModHost";
import { Modal } from "./Modal";
import { hasCommand } from "./shortcuts";
import { remoteErrorMessage } from "./task-display";

/** Returns the keyboard to what had it when the dialog opened, once the dialog is gone. */
function useRestoredFocus() {
  const [previous] = useState(() =>
    typeof document === "undefined" ? null : document.activeElement,
  );
  // React removes the dialog before closing it, so the browser doesn't restore focus itself.
  useEffect(
    () => () => {
      if (previous instanceof HTMLIFrameElement) focusFrame(previous);
      else if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    },
    [previous],
  );
}

/** An input that adds a note to the journal, with a line below it that says how it works. */
export function JournalDialog({
  text,
  onTextChange,
  onClose,
}: {
  text: string;
  onTextChange: (text: string) => void;
  /** The note was saved or discarded. */
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  useRestoredFocus();

  async function save() {
    if (saving || !text.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await window.bottleneck.addNote(text);
      onClose();
    } catch (reason) {
      setError(`Could not save your note: ${remoteErrorMessage(reason)}`);
      setSaving(false);
    }
  }

  function submit(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.key !== "Enter" || !hasCommand(event.nativeEvent))
      return;
    event.preventDefault();
    if (!event.repeat) void save();
  }

  return (
    <Modal
      title="Add a journal note"
      busy={saving}
      onClose={onClose}
      className={styles.journalModal}
      initialFocusRef={input}
    >
      <textarea
        ref={input}
        className={styles.journalInput}
        rows={1}
        aria-label="Journal note"
        aria-describedby={hintId}
        placeholder="Note a thought, idea, or to-do…"
        value={text}
        // Disabling it would drop focus if saving fails.
        readOnly={saving}
        onChange={(event) => onTextChange(event.target.value)}
        onKeyDown={submit}
      />
      {error && (
        <p role="alert" className={`${styles.error} ${styles.journalError}`}>
          {error}
        </p>
      )}
      <div id={hintId} className={styles.journalHint}>
        <span>Saves to your journal. General can review it.</span>
        <span className={styles.journalKeys}>
          <span>
            <kbd>⌘↵</kbd> {saving ? "saving…" : "save"}
          </span>
          <span>
            <kbd>↵</kbd> new line
          </span>
          <span>
            <kbd>esc</kbd> discard
          </span>
          <span>
            <kbd>⌘J</kbd> open journal
          </span>
        </span>
      </div>
    </Modal>
  );
}
