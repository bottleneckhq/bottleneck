import { useState } from "react";

import styles from "../App.module.css";
import type { ConversationWidth } from "./preferences";
import { errorMessage } from "./task-display";
import type { BoardState } from "./use-board";

/** Chooses how a task's conversation is shown. */
export function ConversationSettings({ board }: { board: BoardState }) {
  const [error, setError] = useState<string | null>(null);
  const disabled = board.loading || board.busy;

  function save(saving: Promise<void>) {
    setError(null);
    saving.catch((reason) => setError(errorMessage(reason)));
  }

  return (
    <>
      <div className={styles.agentSettingsCard}>
        <label className={styles.limitField}>
          <span className={styles.agentModeText}>
            <span>Conversation width</span>
            <small>The widest the text in a task’s conversation gets.</small>
          </span>
          <select
            className={styles.agentSearchSelect}
            aria-label="Conversation width"
            disabled={disabled}
            value={board.conversationWidth}
            onChange={(event) =>
              save(board.saveConversationWidth(event.target.value as ConversationWidth))
            }
          >
            <option value="narrow">Narrow</option>
            <option value="standard">Standard</option>
            <option value="wide">Wide</option>
            <option value="full">Full width</option>
          </select>
        </label>
        <label className={styles.limitField}>
          <span className={styles.agentModeText}>
            <span>Collapse previous turns</span>
            <small>
              Show each turn before the latest as one line in a task’s conversation. Click a line to
              expand it.
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            className={styles.switch}
            aria-label="Collapse previous turns"
            checked={board.collapsePreviousTurns}
            disabled={disabled}
            onChange={(event) => save(board.saveCollapsePreviousTurns(event.target.checked))}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </>
  );
}
