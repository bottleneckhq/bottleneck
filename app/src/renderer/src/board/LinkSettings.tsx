import { useState } from "react";

import styles from "../App.module.css";
import type { LinkPreferences } from "./preferences";
import { errorMessage } from "./task-display";
import type { BoardState } from "./use-board";

/** Chooses what a click on a web or file link does. */
export function LinkSettings({ board }: { board: BoardState }) {
  const [error, setError] = useState<string | null>(null);
  const { linkPreferences: preferences } = board;
  const disabled = board.loading || board.busy;

  function save(change: Partial<LinkPreferences>) {
    setError(null);
    void board
      .saveLinkPreferences({ ...preferences, ...change })
      .catch((reason) => setError(errorMessage(reason)));
  }

  return (
    <>
      <div className={styles.agentSettingsCard}>
        <label className={styles.limitField}>
          <span className={styles.agentModeText}>
            <span>Open web links in</span>
            <small>
              {/Mac/.test(navigator.userAgent) ? "⌘-click" : "Ctrl+click"} always uses your browser.
              Right-click for other ways to open a link.
            </small>
          </span>
          <select
            className={styles.agentSearchSelect}
            aria-label="Open web links in"
            disabled={disabled}
            value={preferences.web}
            onChange={(event) => save({ web: event.target.value as LinkPreferences["web"] })}
          >
            <option value="pane">Split pane</option>
            <option value="browser">Your browser</option>
          </select>
        </label>
        <label className={styles.limitField}>
          <span className={styles.agentModeText}>
            <span>Open file links in</span>
            <small>Files that Bottleneck can’t preview always open in their default app.</small>
          </span>
          <select
            className={styles.agentSearchSelect}
            aria-label="Open file links in"
            disabled={disabled}
            value={preferences.file}
            onChange={(event) => save({ file: event.target.value as LinkPreferences["file"] })}
          >
            <option value="app">Split pane</option>
            <option value="defaultApp">Default app</option>
          </select>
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
